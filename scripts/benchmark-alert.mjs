// Keeps one GitHub issue open while a full run's results need a look: a project got slower, is
// drifting slower, or stopped reporting. It judges with the dashboard's own rules
// (dashboard/trends.js) over history.jsonl.
//
//   node scripts/benchmark-alert.mjs history.jsonl [--dry-run]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readHistory } from "./benchmark-history.mjs";

const {
  compareUrl,
  isEmpty,
  isSplit,
  leadGroup,
  pairedCommand,
  percentText,
  poolNames,
  projectDrift,
  ratioOf,
  ratioText,
  referenceChange,
  referenceLabel,
  viewOf
} = await import(new URL("../dashboard/trends.js", import.meta.url).href);
const { slugOf } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);

const metric = "wallMs";
const page = "https://monitor-native-dom.void.app/";
const author = "github-actions[bot]";
/** A slowdown of this many times the noise needs no second run to confirm it. */
const clear = 2;
/**
 * Browser projects need a loss of 10%: two runs of one native-dom build moved their ratios by
 * about 4%, against 2% for suites, so smaller losses there are mostly noise.
 */
const smallestLoss = { suite: 0, browser: -Math.log(0.9) };
/** A project's level is the median of this many results, so one odd run doesn't set it. */
const levelRuns = 3;

/** A project's rows in the comparison it leads with, which `lead` fixes across runs. */
const rowsOf = (run, { kind, project }, lead = leadGroup(run.rows, kind, project)) =>
  run.rows.filter((row) => viewOf(kind, lead)(row) && row.project === project);
const hasResult = (run, project) => rowsOf(run, project).some((row) => ratioOf(row, metric));
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2;
};

/**
 * A project's level before `run`, per reference: the last results among `earlier` (oldest first)
 * that compare with it. One result alone is no level.
 */
function levelBefore(earlier, run, project) {
  const lead = leadGroup(run.rows, project.kind, project.project);
  return rowsOf(run, project, lead).flatMap((row) => {
    const rows = earlier
      .flatMap((other) =>
        rowsOf(other, project, lead).filter(({ reference }) => reference === row.reference)
      )
      .filter((other) => referenceChange(other, row, metric).change !== undefined)
      .slice(-levelRuns);
    if (rows.length < 2) return [];
    return [{ reference: row.reference, rows, from: median(rows.map((r) => ratioOf(r, metric))) }];
  });
}

/** How far a run is from a level, for each reference that still compares with it. */
function changesFrom(level, run, project) {
  const rows = rowsOf(run, project, level.lead);
  return level.references.flatMap(({ reference, rows: before, from }) => {
    const row = rows.find((candidate) => candidate.reference === reference);
    const steps = before
      .map((other) => referenceChange(other, row, metric))
      .filter(({ change }) => change !== undefined);
    if (!steps.length) return [];
    const to = ratioOf(row, metric);
    const threshold = Math.max(...steps.map((step) => step.threshold));
    return [{ reference, from, to, change: Math.log(to / from), threshold }];
  });
}
const isSlower = (changes, times = 1) =>
  changes.length > 0 && changes.every(({ change, threshold }) => -change > times * threshold);

/**
 * What needs a look after the newest run, by replaying the history from its first run, so nothing
 * but the history decides it. Each project is judged by its own runs that had a usable result.
 * Entries have an `id` that stays the same from run to run:
 *
 * - `slower`: below the project's level before it, twice in a row, or once by twice the noise. The
 *   level starts anew after each, so a further slowdown is an entry of its own.
 * - `drift`: the dashboard's slow drift, over the runs since the last listed slowdown or recovery.
 * - `missing`: no usable result twice in a row.
 * - `empty`: the newest run measured nothing at all.
 *
 * A slowdown or drift ends once two runs in a row have half of the loss back. An entry also ends
 * when nothing compares with its level any more; `incomparable` lists those that ended so.
 */
export function replay(history) {
  const projects = new Map();
  const incomparable = [];
  let emptySince;
  for (const run of history) {
    if (isEmpty(run)) {
      emptySince ??= run;
      continue;
    }
    emptySince = undefined;
    const planned = new Set();
    for (const { name, kind } of run.projects) {
      const key = `${kind}-${name}`;
      planned.add(key);
      const project = projects.get(key) ?? { kind, project: name, runs: [], entries: [] };
      projects.set(key, project);
      judge(project, key, run, incomparable);
    }
    // A project taken out of the plan has nothing left to watch.
    for (const [key, project] of projects) if (!planned.has(key)) project.entries = [];
  }
  const entries = [...projects.values()].flatMap((project) => project.entries);
  const newest = history.at(-1);
  if (emptySince)
    entries.push({
      type: "empty",
      id: `empty:${emptySince.number}`,
      since: emptySince,
      latest: newest
    });
  return { entries, incomparable };
}

/** Adds one run to a project's state: ends the entries it settles and adds what it shows. */
function judge(project, key, run, incomparable) {
  const { kind, project: name, runs } = project;
  const add = (type, since, more) =>
    project.entries.push({
      type,
      kind,
      project: name,
      id: `${type}:${key}:${since.number}`,
      since,
      latest: run,
      good: 0,
      ...more
    });
  if (!hasResult(run, project)) {
    project.missing ??= run;
    for (const entry of project.entries.filter(isMissing)) entry.good = 0;
    if (runs.length && project.missing !== run && !project.entries.some(isMissing))
      add("missing", project.missing, { base: runs.at(-1) });
    return;
  }
  project.missing = undefined;
  runs.push(run);
  project.entries = project.entries.filter((entry) => {
    if (isMissing(entry)) return ++entry.good < 2;
    const changes = changesFrom(entry.level, run, project);
    if (!changes.length) {
      incomparable.push(entry);
      return false;
    }
    const recovered = changes.some(({ change }) => change > -entry.loss / 2);
    entry.good = recovered ? entry.good + 1 : 0;
    if (!recovered) Object.assign(entry, { changes, latest: run });
    if (entry.good === 1) entry.recovery = run.number;
    if (entry.good < 2) return true;
    project.recovery = entry.recovery;
    return false;
  });

  const isLarge = (changes) => lossOf(changes) >= smallestLoss[kind];
  const lastSince = (types) =>
    Math.max(
      0,
      ...project.entries.filter(({ type }) => types.includes(type)).map(({ since }) => since.number)
    );
  // A step into the run before, which this run confirms, or into this run when it is clear.
  for (const back of [2, 1]) {
    const at = runs.length - back;
    if (at < 1) continue;
    const [base, since] = [runs[at - 1], runs[at]];
    if (base.nativeCommit === since.nativeCommit) continue;
    const from = lastSince(["slower"]);
    if (since.number <= from) continue;
    const earlier = runs.slice(Math.max(0, at - 14), at).filter(({ number }) => number >= from);
    const level = {
      lead: leadGroup(since.rows, kind, name),
      references: levelBefore(earlier, since, project)
    };
    const step = changesFrom(level, since, project);
    const now = changesFrom(level, run, project);
    if (isSlower(step, back === 1 ? clear : 1) && isSlower(now) && isLarge(step) && isLarge(now))
      add("slower", since, { base, level, changes: now, loss: lossOf(step) });
  }
  // What a recovery left of a loss is not a new drift.
  const from = Math.max(lastSince(["slower", "drift"]), project.recovery ?? 0);
  const recent = runs.filter(({ number }) => number >= from).slice(-14);
  const drift = projectDrift(recent.toReversed(), kind, name);
  if (drift.kind === "slower" && isLarge(drift.changes)) {
    const lead = leadGroup(run.rows, kind, name);
    const first = rowsOf(drift.first, project, lead);
    const references = drift.changes.map(({ reference, from: level }) => ({
      reference,
      from: level,
      rows: first.filter((row) => row.reference === reference)
    }));
    add("drift", run, {
      base: drift.first,
      level: { lead, references },
      changes: drift.changes,
      loss: lossOf(drift.changes)
    });
  }
}
const isMissing = ({ type }) => type === "missing";
/** The smallest loss among the references, as a positive log. */
const lossOf = (changes) => Math.min(...changes.map(({ change }) => -change));

const markerPattern = /<!-- benchmark-alert (\[.*?\]) -->/;
const marker = (ids) => `<!-- benchmark-alert ${JSON.stringify(ids)} -->`;
const markedIds = (issue) => {
  try {
    return JSON.parse(markerPattern.exec(issue.body ?? "")[1]);
  } catch {
    return [];
  }
};

const runLink = (run, hash = "") => `[#${run.number}](${page}?run=${run.number}${hash})`;
const commits = (base, head) =>
  base.nativeCommit === head.nativeCommit
    ? `native-dom ${head.nativeCommit.slice(0, 7)}`
    : `[native-dom ${base.nativeCommit.slice(0, 7)} → ${head.nativeCommit.slice(0, 7)}](${compareUrl(base.nativeCommit, head.nativeCommit)})`;
const names = { slower: "slower", drift: "drifting slower", missing: "without a result" };

/** One entry as a Markdown list item. */
function describe(entry) {
  if (entry.type === "empty")
    return `- **Run ${runLink(entry.since)} measured nothing.** Its native-dom build or every job failed: [see the run](https://github.com/Dunqing/monitor-native-dom/actions/runs/${entry.since.id}).`;
  const { type, kind, project, base, since, latest, level, changes } = entry;
  const label = kind === "browser" ? `${project} (browser)` : project;
  const link = `[**${label}**](${page}?run=${latest.number}#${kind}-${slugOf(project)})`;
  if (type === "missing")
    return `- ${link} has had no usable result since run ${runLink(since)}. Its last one was in run ${runLink(base)}.`;
  const worst = Math.min(...changes.map(({ change }) => change));
  const ratios = changes
    .map(
      ({ reference, from, to, change }) =>
        `${referenceLabel(reference)} ${ratioText(from)} → ${ratioText(to)} (${percentText(change)})`
    )
    .join(", ");
  const lines = [
    type === "drift"
      ? `- ${link} drifted ${percentText(worst).slice(1)} slower over runs ${runLink(base)} to ${runLink(since)}: ${commits(base, since)}.`
      : `- ${link} is ${percentText(worst).slice(1)} slower since run ${runLink(since)}: ${commits(base, since)}.`,
    `  ${poolNames[level.lead]}: ${ratios}`
  ];
  if (kind === "suite" && base.nativeCommit !== since.nativeCommit && !isSplit(latest, project))
    lines.push(
      "",
      "  To confirm it on one machine:",
      "",
      "  ```sh",
      `  ${pairedCommand(project, base.nativeCommit, since.nativeCommit)}`,
      "  ```"
    );
  return lines.join("\n");
}

function issueTitle(entries) {
  if (entries.some(({ type }) => type === "empty"))
    return "Benchmarks: the latest run measured nothing";
  const parts = Object.entries(names).flatMap(([type, text]) => {
    const projects = [
      ...new Set(entries.filter((entry) => entry.type === type).map(({ project }) => project))
    ];
    if (!projects.length) return [];
    return [`${projects.length > 3 ? `${projects.length} projects` : projects.join(", ")} ${text}`];
  });
  return `Benchmarks: ${parts.join("; ")}`;
}

const issueBody = (entries, newest) =>
  [
    `After run ${runLink(newest)}:`,
    "",
    entries.map(describe).join("\n"),
    "",
    "Updated after each full run. It closes itself once everything here has recovered for two runs in a row, or no longer compares. Close it yourself to accept the current results.",
    "",
    marker(entries.map(({ id }) => id))
  ].join("\n");

/** The entries that nobody has accepted. */
export const findAlerts = (history, accepted = new Set()) =>
  replay(history).entries.filter(({ id }) => !accepted.has(id));

/**
 * The GitHub requests that bring the alert issue up to date, given the repository's issues. An
 * issue that a person closed accepts what it listed: this one empties the list before it closes
 * one itself.
 */
export function planAlert(history, issues, { assignee } = {}) {
  // Anyone can open an issue in a public repository, so only the workflow's own count.
  const own = issues.filter(
    (issue) =>
      issue.user?.login === author && !issue.pull_request && markerPattern.test(issue.body ?? "")
  );
  const accepted = new Set(own.filter(({ state }) => state === "closed").flatMap(markedIds));
  const { entries: all, incomparable } = replay(history);
  const entries = all.filter(({ id }) => !accepted.has(id));
  const open = own.find(({ state }) => state === "open");
  const newest = history.at(-1);
  if (!open)
    return entries.length
      ? [
          {
            method: "POST",
            path: "issues",
            body: {
              title: issueTitle(entries),
              body: issueBody(entries, newest),
              ...(assignee ? { assignees: [assignee] } : {})
            }
          }
        ]
      : [];

  const path = `issues/${open.number}`;
  const known = new Set(markedIds(open));
  const added = entries.filter(({ id }) => !known.has(id));
  const lost = incomparable.filter(({ id }) => known.has(id)).map(({ project }) => project);
  const comment = [
    added.length && `New after run ${runLink(newest)}:\n\n${added.map(describe).join("\n")}`,
    lost.length &&
      `No longer watched, as the test setup changed and the results don't compare: ${[...new Set(lost)].join(", ")}. This doesn't mean the slowdown is gone.`,
    !entries.length &&
      (lost.length
        ? "Nothing else is left to look at."
        : `Nothing left to look at after run ${runLink(newest)}.`)
  ]
    .filter(Boolean)
    .join("\n\n");
  const content = entries.length
    ? { title: issueTitle(entries), body: issueBody(entries, newest) }
    : {
        body: open.body.replace(markerPattern, marker([])),
        state: "closed",
        state_reason: "completed"
      };
  // An edit notifies nobody, so news gets a comment. It goes first: the edit records it as told.
  return [
    ...(comment ? [{ method: "POST", path: `${path}/comments`, body: { body: comment } }] : []),
    ...(entries.length && open.title === content.title && open.body === content.body
      ? []
      : [{ method: "PATCH", path, body: content }])
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, option] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY ?? "Dunqing/monitor-native-dom";
  const api = (args, input) =>
    execFileSync("gh", ["api", ...args], { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  const issues = [];
  for (let page = 1; ; page++) {
    const batch = JSON.parse(
      api([`repos/${repository}/issues?state=all&per_page=100&page=${page}`])
    );
    issues.push(...batch);
    if (batch.length < 100) break;
  }
  const requests = planAlert(readHistory(readFileSync(path, "utf8")), issues, {
    assignee: repository.split("/")[0]
  });
  if (!requests.length) console.log("Nothing to change.");
  for (const { method, path, body } of requests) {
    console.log(`${method} ${path}\n${body.title ?? ""}\n${body.body}\n`);
    if (option !== "--dry-run")
      api(["-X", method, `repos/${repository}/${path}`, "--input", "-"], JSON.stringify(body));
  }
}
