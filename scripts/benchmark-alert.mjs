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
  incomparable,
  isEmpty,
  isSetupChange,
  leadGroup,
  pairedCommand,
  percentText,
  poolNames,
  projectChange,
  projectDrift,
  ratioOf,
  ratioText,
  referenceLabel,
  floor,
  trendProjects,
  viewOf
} = await import(new URL("../dashboard/trends.js", import.meta.url).href);
const { slugOf } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);

const metric = "wallMs";
const page = "https://monitor-native-dom.void.app/";
const author = "github-actions[bot]";
/** A slowdown of this many times the noise needs no second run to confirm it. */
const clear = 2;

/** A project's rows in the comparison it leads with, which `lead` fixes across runs. */
const rowsOf = (run, { kind, project }, lead = leadGroup(run.rows, kind, project)) =>
  run.rows.filter((row) => viewOf(kind, lead)(row) && row.project === project);
const changeBetween = (before, after, project) => {
  const lead = leadGroup(after.rows, project.kind, project.project);
  return projectChange(rowsOf(before, project, lead), rowsOf(after, project, lead), metric);
};
const compared = ({ changes }) => changes.filter(({ change }) => change !== undefined);
/** Whether the setup or a reference's version changed, so two runs' levels no longer compare. */
const setupChanged = (before, after, project) => {
  const lead = leadGroup(after.rows, project.kind, project.project);
  const earlier = rowsOf(before, project, lead);
  return rowsOf(after, project, lead).some((row) =>
    isSetupChange(
      incomparable(
        earlier.find(({ reference }) => reference === row.reference),
        row,
        metric
      )
    )
  );
};
const hasResult = (run, project) => rowsOf(run, project).some((row) => ratioOf(row, metric));

/**
 * What needs a look after the newest run, by replaying the history from its first run, so nothing
 * but the history decides it. Entries have an `id` that stays the same from run to run:
 *
 * - `slower`: slower than the run before it (`base`) twice in a row, or once by twice the noise.
 * - `drift`: the dashboard's slow drift, unless a listed slowdown already explains it.
 * - `missing`: no usable result twice in a row, where the run before had one.
 * - `empty`: the newest run measured nothing at all.
 *
 * An entry ends after two runs in a row without the problem, or when a setup change means that the
 * runs no longer compare. One whose id is in `accepted` stays unlisted.
 */
export function findAlerts(history, accepted = new Set()) {
  let active = [];
  const runs = [];
  for (const run of history) {
    if (isEmpty(run)) continue;
    runs.push(run);
    const [last, first] = [runs.at(-2), runs.at(-3)];
    active = active.filter((entry) => {
      const state = entryState(entry, run);
      entry.good = state === "good" ? entry.good + 1 : state === "bad" ? 0 : entry.good;
      if (state === "bad") entry.latest = run;
      return state !== "over" && entry.good < 2;
    });
    if (!last) continue;
    const listed = (type, { kind, project }) =>
      active.filter(
        (entry) => entry.type === type && entry.kind === kind && entry.project === project
      );
    const add = (type, project, since, more) =>
      active.push({
        type,
        ...project,
        id: `${type}:${project.kind}-${project.project}:${since.number}`,
        since,
        latest: run,
        good: 0,
        ...more
      });
    for (const kind of ["suite", "browser"]) {
      for (const name of trendProjects(run, kind)) {
        const project = { kind, project: name };
        // The step into this run, or into the last one when this run confirms it.
        const steps = [
          [last, run],
          [first, last]
        ];
        for (const [base, since] of steps) {
          if (!base || base.nativeCommit === since.nativeCommit) continue;
          const step = changeBetween(base, since, project);
          if (step.kind !== "slower") continue;
          const isClear = compared(step).every(
            ({ change, threshold }) => -change >= clear * threshold
          );
          const confirmed = since === last && changeBetween(base, run, project).kind === "slower";
          const id = `slower:${kind}-${name}:${since.number}`;
          if (
            (since === run ? isClear : confirmed) &&
            listed("slower", project).every((entry) => entry.id !== id && accepted.has(entry.id))
          )
            add("slower", project, since, { base });
        }
        const drift = projectDrift([...runs].reverse().slice(0, 14), kind, name);
        if (drift.kind !== "slower") continue;
        // A listed slowdown within these runs explains the drift, and so does an accepted drift.
        const from = drift.first.number;
        if (
          listed("slower", project).every(({ since }) => since.number <= from) &&
          listed("drift", project).every(
            ({ id, since }) => accepted.has(id) && since.number <= from
          )
        )
          add("drift", project, run, { base: drift.first, drift });
      }
      for (const { name } of run.projects.filter((project) => project.kind === kind)) {
        const project = { kind, project: name };
        if (first && !listed("missing", project).length && hasResult(first, project))
          if (!hasResult(last, project) && !hasResult(run, project))
            add("missing", project, last, { base: first });
      }
    }
  }
  const newest = history.at(-1);
  if (newest && isEmpty(newest))
    active.push({ type: "empty", id: `empty:${newest.number}`, since: newest, latest: newest });
  return active.filter(({ id }) => !accepted.has(id));
}

/** Whether a run still shows an entry's problem: "bad", "good", "unknown", or "over". */
function entryState(entry, run) {
  // A project taken out of the plan has nothing left to watch.
  if (!run.projects.some(({ name, kind }) => name === entry.project && kind === entry.kind))
    return "over";
  if (entry.type === "missing") return hasResult(run, entry) ? "good" : "bad";
  if (setupChanged(entry.base, run, entry)) return "over";
  if (entry.type === "drift") {
    // Its levels are medians, so it is over once a reference is back within 5% of the first one.
    const rows = rowsOf(run, entry);
    const moves = entry.drift.changes.flatMap(({ reference, from }) => {
      const ratio = ratioOf(
        rows.find((row) => row.reference === reference),
        metric
      );
      return ratio ? [Math.log(ratio / from)] : [];
    });
    if (!moves.length) return "unknown";
    return moves.every((move) => move <= -floor) ? "bad" : "good";
  }
  const { kind } = changeBetween(entry.base, run, entry);
  return kind === "nc" ? "unknown" : kind === "slower" ? "bad" : "good";
}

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
  const { type, kind, project, base, since, latest } = entry;
  const label = kind === "browser" ? `${project} (browser)` : project;
  const link = `[**${label}**](${page}?run=${latest.number}#${kind}-${slugOf(project)})`;
  if (type === "missing")
    return `- ${link} has had no usable result since run ${runLink(since)}. Its last one was in run ${runLink(base)}.`;
  const lead = leadGroup(latest.rows, kind, project);
  const changes =
    type === "drift" ? entry.drift.changes : compared(changeBetween(base, latest, entry));
  const worst = Math.min(...changes.map(({ change }) => change));
  const ratios = changes
    .map(
      ({ reference, from, to, change }) =>
        `${referenceLabel(reference)} ${ratioText(from)} → ${ratioText(to)} (${percentText(change)})`
    )
    .join(", ");
  const head = type === "drift" ? entry.drift.last : since;
  const lines = [
    type === "drift"
      ? `- ${link} drifted ${percentText(worst).slice(1)} slower over runs ${runLink(base)} to ${runLink(head)}: ${commits(base, head)}.`
      : `- ${link} is ${percentText(worst).slice(1)} slower since run ${runLink(since)}: ${commits(base, since)}.`,
    `  ${poolNames[lead]}: ${ratios}`
  ];
  if (kind === "suite" && base.nativeCommit !== head.nativeCommit)
    lines.push(
      "",
      "  To confirm it on one machine:",
      "",
      "  ```sh",
      `  ${pairedCommand(project, base.nativeCommit, head.nativeCommit)}`,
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
    "Updated after each full run. It closes itself once every project here is fine for two runs in a row. Close it yourself to accept the current results.",
    "",
    marker(entries.map(({ id }) => id))
  ].join("\n");

/**
 * The GitHub requests that bring the alert issue up to date, given the repository's issues. A new
 * entry on an open issue gets a comment, as an edit notifies nobody. An issue that a person
 * closed accepts what it listed: this one empties the list before it closes one itself.
 */
export function planAlert(history, issues, { assignee } = {}) {
  // Anyone can open an issue in a public repository, so only the workflow's own count.
  const own = issues.filter(
    (issue) =>
      issue.user?.login === author && !issue.pull_request && markerPattern.test(issue.body ?? "")
  );
  const accepted = new Set(own.filter(({ state }) => state === "closed").flatMap(markedIds));
  const entries = findAlerts(history, accepted);
  const open = own.find(({ state }) => state === "open");
  const newest = history.at(-1);
  if (!entries.length) {
    if (!open) return [];
    const path = `issues/${open.number}`;
    return [
      {
        method: "POST",
        path: `${path}/comments`,
        body: { body: `Nothing left to look at after run ${runLink(newest)}.` }
      },
      {
        method: "PATCH",
        path,
        body: {
          body: open.body.replace(markerPattern, marker([])),
          state: "closed",
          state_reason: "completed"
        }
      }
    ];
  }
  const content = { title: issueTitle(entries), body: issueBody(entries, newest) };
  if (!open)
    return [
      {
        method: "POST",
        path: "issues",
        body: { ...content, ...(assignee ? { assignees: [assignee] } : {}) }
      }
    ];
  if (open.title === content.title && open.body === content.body) return [];
  const known = new Set(markedIds(open));
  const added = entries.filter(({ id }) => !known.has(id));
  const path = `issues/${open.number}`;
  return [
    { method: "PATCH", path, body: content },
    ...(added.length
      ? [
          {
            method: "POST",
            path: `${path}/comments`,
            body: { body: `New after run ${runLink(newest)}:\n\n${added.map(describe).join("\n")}` }
          }
        ]
      : [])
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
