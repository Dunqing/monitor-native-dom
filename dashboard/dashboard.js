import { closeInfo, info, keepInfo, placeInfo } from "./info.js";
import { cpuBreakdownPath, renderCpuBreakdown } from "./cpu-breakdown.js";
import {
  evenBand,
  hideTrendTip,
  referenceLabel,
  renderChanges,
  renderDrift,
  series,
  shortDate,
  trendChart,
  trendRuns,
  isEmpty
} from "./trends.js";
import { renderExperiments } from "./experiments.js";

const repo = "https://github.com/Dunqing/monitor-native-dom";
const source =
  "https://raw.githubusercontent.com/Dunqing/monitor-native-dom/benchmark-data/results.json";
// Browser rows mix two native-dom pools against one Chromium run, so each pool gets its own view
// and every table row stays one project.
// Each view is named by where each side runs. The project's own pool, the same for every DOM, is
// the DOM comparison and leads; realmPool is native-dom's default pool, compared end-to-end against
// the others on the project's pool, and, for opted-in projects, against them with isolation off.
const views = {
  main: {
    group: "main",
    description:
      "Every DOM on the project's own Vitest pool or Jest, with its settings: a DOM comparison."
  },
  realm: {
    group: "realm",
    note: "realmPool",
    endToEnd: true,
    description:
      "native-dom on realmPool, its default pool; happy-dom and jsdom on the project's pool. What switching to native-dom gets you, including realmPool's own speedup, so not a DOM comparison."
  },
  "realm-matched": {
    group: "realm-matched",
    note: "cost of isolation",
    description:
      "native-dom on realmPool; happy-dom and jsdom with Vitest isolation off, which shares one environment between files and breaks most suites. Shows what realmPool's per-file isolation still costs. Only projects that opt in."
  },
  noisolate: {
    group: "noisolate",
    description:
      "Every DOM on the project's pool with Vitest isolation off, which shares one environment between files and breaks most suites. Like for like, but only projects that opt in."
  },
  browser: {
    group: "browser",
    description: "native-dom's browser mode against Chromium, both on the project's pool.",
    pool: (pool) => pool !== "realmPool"
  },
  "browser-realm": {
    group: "browser",
    note: "realmPool",
    endToEnd: true,
    description:
      "native-dom's browser mode on realmPool, its default pool, against Chromium on the project's pool. Includes realmPool's own speedup.",
    pool: (pool) => pool === "realmPool"
  },
  vm: {
    group: "vm",
    description: "Every DOM on Vitest's vmForks pool. Optional."
  }
};
/** Comparisons only opted-in projects have: what isolation costs, and suites run without it. */
const diagnosticViews = new Set(["realm-matched", "noisolate", "vm"]);
const referenceOrder = ["happy-dom", "jsdom", "chromium"];
const metricText = {
  wallMs: {
    label: "wall time",
    more: "slower",
    less: "faster",
    win: "Faster",
    description:
      "Median wall time of the timed rounds; small print shows the fastest–slowest round."
  },
  peakPssMB: {
    label: "peak memory",
    more: "more memory",
    less: "less memory",
    win: "Less memory",
    description: "Median peak proportional memory (PSS) of the whole process tree."
  },
  ownCostMs: {
    label: "DOM + setup",
    more: "more DOM time",
    less: "less DOM time",
    win: "Less DOM time",
    description: "Environment setup plus DOM CPU time. This is not total runner CPU."
  }
};
const reasonText = {
  "different tests": "sides ran different tests",
  "tests changed": "tests changed between rounds",
  "warmup failed": "tests failed",
  "failed tests/run": "tests failed",
  "missing counts": "no test counts",
  "unverified tests": "test identities not verified",
  "pool mismatch": "unexpected worker pool",
  "incomplete rounds": "incomplete rounds",
  "invalid time": "invalid time",
  "no plan": "no benchmark plan",
  "missing build": "native build not recorded",
  "missing checkout": "checkout not recorded",
  "revision changed": "revision changed between rounds",
  "different pools": "sides used different pools",
  "different revisions": "sides tested different revisions",
  "wrong build": "wrong native-dom build",
  "unexpected environment": "unexpected DOM",
  "isolation mismatch": "sides ran with different isolation",
  "DOM version changed": "DOM version changed between rounds",
  "invalid CPU profile": "invalid CPU profile"
};
// One or two words for a project row; the full reasons are in its tooltip.
const shortReason = (reason) =>
  /failed/.test(reason)
    ? "failed"
    : /different tests|changed between rounds/.test(reason)
      ? "unstable"
      : "not comparable";
// Differences under 5% are called even, as are wall times whose round ranges overlap.
export { evenBand };
const ratioText = (number) =>
  `${number < 10 ? number.toFixed(2) : number.toLocaleString("en", { maximumSignificantDigits: 3 })}×`;
const positive = (value) => Number.isFinite(value) && value > 0;

export function ratioFor(row, metric) {
  const actual = row.native?.[metric];
  const reference = row.other?.[metric];
  if (row.reasons.length || (metric === "ownCostMs" && row.invalidProfile)) return;
  if (positive(actual) && positive(reference) && positive(reference / actual))
    return reference / actual;
}

export function historicalChange(row, metric, run, runs) {
  const current = row.native?.[metric];
  const noise = row.history?.[metric];
  if (!row.history?.key || !positive(current) || !Number.isFinite(noise)) return;
  let baseline;
  for (const previous of runs) {
    if (
      previous.number >= run.number ||
      previous.nativeCommit === run.nativeCommit ||
      (baseline && previous.number <= baseline.number)
    )
      continue;
    const match = previous.rows.find(
      (candidate) =>
        candidate.history?.key === row.history.key &&
        Number.isFinite(candidate.history[metric]) &&
        positive(candidate.native?.[metric])
    );
    if (match)
      baseline = {
        number: previous.number,
        value: match.native[metric],
        noise: match.history[metric]
      };
  }
  if (!baseline || Math.abs(Math.log(current / baseline.value)) <= Math.max(noise, baseline.noise))
    return;
  return { number: baseline.number, percent: (current / baseline.value - 1) * 100 };
}

function format(value, metric) {
  if (!Number.isFinite(value)) return "–";
  return metric === "peakPssMB" ? `${value.toFixed(0)} MB` : `${(value / 1000).toFixed(2)} s`;
}

function wallRange(measure) {
  const range = measure?.wallRangeMs;
  if (!range || range.length !== 2 || !range.every(positive)) return;
  return range;
}

function rangesOverlap(left, right) {
  return Boolean(left && right && left[0] <= right[1] && right[0] <= left[1]);
}

function describeReasons(pair, metric) {
  const reasons = pair.reasons.map((reason) => {
    const text = reasonText[reason] ?? reason;
    const [nativePassed, otherPassed] = [pair.native?.passed, pair.other?.passed];
    return reason === "different tests" &&
      Number.isFinite(nativePassed) &&
      Number.isFinite(otherPassed) &&
      nativePassed !== otherPassed
      ? `${text} (${nativePassed.toLocaleString("en")} vs ${otherPassed.toLocaleString("en")} passed)`
      : text;
  });
  if (metric === "ownCostMs" && pair.invalidProfile)
    reasons.push(reasonText["invalid CPU profile"]);
  return [...new Set(reasons)];
}

/**
 * Classifies one native-dom ↔ reference pair. `win` means native-dom used less of the metric.
 * Non-comparable pairs keep their reasons so the table can flag them rather than hide them.
 */
export function verdict(pair, metric) {
  if (!pair) return { kind: "missing" };
  const reasons = describeReasons(pair, metric);
  if (reasons.length) return { kind: "invalid", reasons };
  const ratio = ratioFor(pair, metric);
  if (ratio === undefined) return { kind: "missing" };
  const indicative = Boolean(pair.indicative);
  // Prefer the job's own A/A noise band when the feed has one for this metric.
  const tie = pair.tie?.[metric];
  if (typeof tie === "boolean") {
    return { kind: tie ? "even" : ratio > 1 ? "win" : "loss", ratio, noise: tie, indicative };
  }
  const overlap =
    metric === "wallMs" &&
    pair.rounds > 1 &&
    rangesOverlap(wallRange(pair.native), wallRange(pair.other));
  const within = Math.abs(Math.log(ratio)) < Math.log(evenBand);
  const kind = overlap || within ? "even" : ratio > 1 ? "win" : "loss";
  return { kind, ratio, overlap, indicative };
}

const describeMachine = ({ cpu, cores, memoryGB }) => `${cpu} ×${cores}, ${memoryGB} GB`;

/** Which machine a project ran on; split projects can land on different ones. */
export function machineText(project) {
  if (project?.machine) return `Ran on ${describeMachine(project.machine)}`;
  const parts = project?.partMachines;
  if (!parts?.length) return undefined;
  const unique = [...new Set(parts.map(describeMachine))];
  return unique.length === 1
    ? `Ran on ${unique[0]}`
    : `Parts ran on different machines: ${unique.join("; ")}`;
}

export function verdictText(result, reference, metric) {
  const name = referenceLabel(reference);
  const words = metricText[metric];
  switch (result.kind) {
    case "win":
      return `${name} ${ratioText(result.ratio)} ${words.more}`;
    case "loss":
      return `${name} ${ratioText(1 / result.ratio)} ${words.less}`;
    case "even":
      if (result.noise) return `Even: within noise (${ratioText(result.ratio)})`;
      return result.overlap && Math.abs(Math.log(result.ratio)) >= Math.log(evenBand)
        ? `Even: rounds overlap (${ratioText(result.ratio)})`
        : `About even (${ratioText(result.ratio)})`;
    case "invalid":
      return "Not comparable";
    default:
      return "Not measured";
  }
}

/**
 * What every side left out of a project's run, from the feed's `excluded` counts. Failures that
 * still run in place are not left out, so they are listed but not added to the total.
 */
export function excludedText(excluded) {
  if (!excluded || typeof excluded !== "object") return;
  const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const byDom = Object.entries(excluded.byDom ?? {}).map(([dom, n]) => [dom, count(n)]);
  const tests =
    count(excluded.nativeDom) + count(excluded.skipList) + byDom.reduce((sum, [, n]) => sum + n, 0);
  const files = count(excluded.excludedFiles);
  const parts = [
    count(excluded.nativeDom) && `${count(excluded.nativeDom)} native-dom fails`,
    ...byDom.filter(([, n]) => n).map(([dom, n]) => `${n} ${dom.replace(/,/g, " + ")} fails`),
    count(excluded.skipList) && `${count(excluded.skipList)} benchmark skip list`,
    files && `${files} file${files === 1 ? "" : "s"} excluded`,
    count(excluded.runInPlace) && `${count(excluded.runInPlace)} known failures run in place`
  ].filter(Boolean);
  if (!tests && !files && !parts.length) return;
  const short = [
    tests && `${tests} test${tests === 1 ? "" : "s"}`,
    files && `${files} file${files === 1 ? "" : "s"}`
  ]
    .filter(Boolean)
    .join(" + ");
  return {
    short: short ? `${short} skipped on every DOM` : undefined,
    detail: `Skipped on every DOM: ${parts.join(", ")}`
  };
}

/** A project whose left-out share reaches this gets a note in its row. */
const largeShare = 0.05;

/**
 * The tests native-dom fails, which every DOM skips so that all run the same ones, against the
 * tests that ran: in total and per project. Each project counts once, however many rows it has.
 */
export function leftOut(rows) {
  const projects = new Map();
  for (const { group, project, excluded, native, other } of rows) {
    const kind = group === "browser" ? "browser" : "suite";
    const key = `${kind}:${project}`;
    const entry = projects.get(key) ?? { project, kind, skipped: 0, ran: 0 };
    projects.set(key, entry);
    const own = Object.entries(excluded?.byDom ?? {}).filter(([doms]) =>
      doms.split(",").includes("native-dom")
    );
    const counts = [excluded?.nativeDom, ...own.map(([, count]) => count)];
    const skipped = counts.filter(positive).reduce((sum, count) => sum + count, 0);
    entry.skipped = Math.max(entry.skipped, skipped);
    // A failed side has fewer passes, so the fullest one says how many ran.
    entry.ran = Math.max(entry.ran, ...[native?.passed, other?.passed].filter(positive));
  }
  const list = [...projects.values()].map((entry) => {
    const share = entry.ran ? entry.skipped / (entry.skipped + entry.ran) : 0;
    return { ...entry, share, large: share >= largeShare };
  });
  const total = (key) => list.reduce((sum, entry) => sum + entry[key], 0);
  return { skipped: total("skipped"), ran: total("ran"), projects: list };
}

const grouped = (number) => number.toLocaleString("en");
const sharePercent = (share) => `${Math.round(share * 100)}%`;

/** What the headline numbers leave out: a few words to show, and the detail behind them. */
export function leftOutText({ skipped, ran, projects }) {
  if (!skipped || !ran) return;
  const large = projects
    .filter((project) => project.large)
    .sort((a, b) => b.share - a.share)
    .map(({ project, share }) => `${project} ${sharePercent(share)}`);
  const about = ran.toLocaleString("en", { maximumSignificantDigits: 4 });
  const share = sharePercent(skipped / (skipped + ran));
  return {
    short: `${grouped(skipped)} tests (${share}) skipped: native-dom fails them`,
    detail: `Every DOM skips them, so all run the same work; about ${about} tests ran.${large.length ? ` Most skipped: ${large.join(", ")}.` : ""}`
  };
}

const profilesPattern =
  /^https:\/\/github\.com\/Dunqing\/monitor-native-dom\/actions\/runs\/(\d+)\/artifacts\/\d+$/;

/**
 * The project's CPU-profile download, when its job uploaded one. Profiles come from the
 * project-pool comparison, so other views don't link them.
 */
export function profilesLink(run, project, viewKey) {
  if (viewKey !== "main") return;
  const kind = views[viewKey].group === "browser" ? "browser" : "suite";
  const entry = run.projects?.find(({ name, kind: k }) => name === project.project && k === kind);
  const match = profilesPattern.exec(entry?.profiles ?? "");
  return match && match[1] === String(run.id) ? entry.profiles : undefined;
}

/** A reference's version when every row in the view agrees on it, for the column header. */
export function sharedVersion(projects, reference) {
  const versions = new Set(
    projects.flatMap((project) => project.pairs[reference]?.other?.domVersion ?? [])
  );
  return versions.size === 1 ? [...versions][0] : undefined;
}

/** One entry per project: native-dom once, with each reference that ran beside it. */
export function projectRows(rows, viewKey) {
  const view = views[viewKey];
  if (!view) return [];
  const projects = new Map();
  for (const row of rows) {
    if (row.group !== view.group || (view.pool && !view.pool(row.pool))) continue;
    // Pairs only share a row when they share the same native-dom measurement.
    const key = JSON.stringify([row.project, row.pool, row.native ?? null]);
    let project = projects.get(key);
    if (!project) {
      project = {
        project: row.project,
        pool: row.pool,
        rounds: row.rounds,
        parts: row.parts,
        machine: row.machine,
        partMachines: row.partMachines,
        native: row.native,
        excluded: row.excluded,
        endToEnd: Boolean(view.endToEnd || row.endToEnd),
        pairs: {}
      };
      projects.set(key, project);
    }
    project.pairs[row.reference] ??= row;
  }
  return [...projects.values()];
}

export function referencesIn(projects) {
  const present = new Set(projects.flatMap((project) => Object.keys(project.pairs)));
  return [
    ...referenceOrder.filter((reference) => present.has(reference)),
    ...[...present].filter((reference) => !referenceOrder.includes(reference)).sort()
  ];
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.sqrt(sorted[middle - 1] * sorted[middle]);
}

/** Headline counts for one reference. Only comparable pairs count toward the totals. */
export function headline(projects, reference, metric) {
  const counts = { win: 0, loss: 0, even: 0, invalid: 0, missing: 0, indicative: 0 };
  const ratios = [];
  for (const project of projects) {
    const pair = project.pairs[reference];
    if (!pair) continue;
    const result = verdict(pair, metric);
    counts[result.kind]++;
    if (result.ratio !== undefined) ratios.push(result.ratio);
    if (result.indicative) counts.indicative++;
  }
  return {
    ...counts,
    comparable: ratios.length,
    typical: ratios.length ? median(ratios) : undefined
  };
}

export function typicalText(typical, metric) {
  const words = metricText[metric];
  if (typical === undefined) return "";
  if (Math.abs(Math.log(typical)) < Math.log(evenBand))
    return `typically about even (${ratioText(typical)})`;
  return typical > 1
    ? `typically ${ratioText(typical)} ${words.less}`
    : `typically ${ratioText(1 / typical)} ${words.more}`;
}

/** What the filter compares: letters and digits only, so "React Query" finds react-query. */
export const searchKey = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const lastUpdate = (run) => Date.parse(run.updatedAt ?? run.publishedAt);
// Scheduled jobs can take six hours. A cancelled workflow never publishes completion, so a run
// also stops being live once a newer full run finished after its last update. Runs can overlap
// (only runs with the same inputs queue), so a newer run that has merely started proves nothing,
// and a run still publishing after that finish (a re-run attempt, say) stays live.
export const isLive = (run, now = Date.now(), runs = []) =>
  Boolean(run.inProgress) &&
  now - lastUpdate(run) < 8 * 60 * 60 * 1000 &&
  !runs.some(
    (other) =>
      other.number > run.number &&
      other.full &&
      !other.inProgress &&
      lastUpdate(other) >= lastUpdate(run)
  );

/** Every run, newest first. */
export const orderedRuns = (runs) => [...runs].sort((a, b) => b.number - a.number);

/**
 * The run the page opens with: the newest finished full run. A run in progress has only some of
 * its projects, so its totals would mislead; it leads only when there is nothing else to show. A
 * run without a single result comes last.
 */
export function defaultRun(runs, now = Date.now()) {
  const priority = (run) =>
    isEmpty(run)
      ? -1
      : run.full && !run.inProgress
        ? 3
        : isLive(run, now, runs)
          ? 2
          : run.full
            ? 1
            : 0;
  return [...runs].sort((a, b) => priority(b) - priority(a) || b.number - a.number)[0];
}

/** How many of a run's projects have finished. */
export const finishedProjects = (run) =>
  run.inProgress ? run.projects.filter(({ status }) => status).length : run.projects.length;

/**
 * What to say above the results about other runs, as parts of text and `{ run, text }` links:
 * the shown run is still going, another one is, or a newer full run has finished, with results
 * or without.
 */
export function runNotice(runs, shown, now = Date.now()) {
  const progress = (run) => `${finishedProjects(run)} of ${run.projects.length} projects finished`;
  const latest = defaultRun(runs, now);
  const newer = latest.number > shown.number && !latest.inProgress ? latest : undefined;
  const parts = [];
  if (isLive(shown, now, runs)) {
    parts.push(
      `Run #${shown.number} is still in progress, so these figures cover only part of it.`
    );
    if (latest !== shown)
      parts.push(" ", { run: latest, text: `Show run #${latest.number}, the latest finished run` });
    return parts;
  }
  if (isEmpty(shown)) {
    parts.push(`Run #${shown.number} measured nothing.`);
    if (!isEmpty(latest) && !newer)
      parts.push(" ", { run: latest, text: `Show run #${latest.number}` }, ".");
  }
  if (newer)
    parts.push(
      parts.length ? " " : "",
      "Newer results: ",
      { run: newer, text: `run #${newer.number}` },
      "."
    );
  // The newest full run, when it is newer than the newest results.
  const [newest] = orderedRuns(runs.filter(({ full, inProgress }) => full && !inProgress));
  if (newest && newest !== shown && newest.number > latest.number && isEmpty(newest))
    parts.push(
      parts.length ? " " : "",
      { run: newest, text: `Run #${newest.number}` },
      " measured nothing."
    );
  for (const run of runs)
    if (run !== shown && isLive(run, now, runs))
      parts.push(
        parts.length ? " " : "",
        { run, text: `Run #${run.number}` },
        ` is in progress: ${progress(run)}.`
      );
  return parts;
}

/**
 * Runs `render`, which replaces part of the page, and gives the keyboard focus back to the new
 * copy of the control that had it: the same kind of control with the same name, or else in the
 * same place, under the nearest ancestor with an id. An open info popover stays open.
 */
export function keepFocus(document, render) {
  const active = document.activeElement;
  const scope = active?.parentElement?.closest("[id]");
  if (!scope) return keepInfo(document, render);
  const alike = () =>
    [...(document.getElementById(scope.id)?.querySelectorAll(active.tagName) ?? [])].filter(
      ({ className }) => String(className) === String(active.className)
    );
  const nameOf = (node) => node.title || node.getAttribute("aria-label") || node.textContent.trim();
  const [index, name] = [alike().indexOf(active), nameOf(active)];
  const result = keepInfo(document, render);
  if (!active.isConnected) {
    const nodes = alike();
    (nodes.find((node) => nameOf(node) === name) ?? nodes[index])?.focus({ preventScroll: true });
  }
  return result;
}

/** The metrics the tables can show, by their name in the URL (?metric=memory). */
export const tableMetrics = { wall: "wallMs", memory: "peakPssMB", "dom-setup": "ownCostMs" };

/** The table metric a URL asks for; wall time unless it names another. */
export function metricFromUrl(href) {
  const name = new URL(href).searchParams.get("metric");
  return Object.hasOwn(tableMetrics, name ?? "") ? tableMetrics[name] : "wallMs";
}

/**
 * Every comparison on one page. Each table column group is one comparison and metric; its
 * sub-columns are the references. The project pool, a DOM comparison, leads; realmPool against
 * the project pool (end-to-end) follows for every project; realmPool against isolation off, a
 * diagnostic only opted-in projects have, comes last. Every metric, or only
 * `only`'s when given.
 */
export function matrixGroups(rows, kind, only) {
  const has = (view) => projectRows(rows, view).length > 0;
  const group = (view, metric, title, extra = {}) =>
    has(view) && (!only || metric === only)
      ? [
          {
            view,
            metric,
            title,
            endToEnd: Boolean(views[view].endToEnd),
            note: views[view].note,
            ...extra
          }
        ]
      : [];
  if (kind === "browser")
    return [
      ...group("browser", "wallMs", "Same test pool · wall time"),
      ...group("browser", "peakPssMB", "Same test pool · peak memory"),
      ...group("browser-realm", "wallMs", "native-dom's default pool · wall time"),
      ...group("browser-realm", "peakPssMB", "native-dom's default pool · peak memory")
    ];
  return [
    ...group("main", "wallMs", "Same test pool · wall time"),
    ...group("main", "peakPssMB", "Same test pool · peak memory"),
    ...group("main", "ownCostMs", "Same test pool · DOM + setup"),
    ...group("realm", "wallMs", "native-dom's default pool · wall time"),
    ...group("realm", "peakPssMB", "native-dom's default pool · peak memory"),
    ...group("realm", "ownCostMs", "native-dom's default pool · DOM + setup"),
    ...group("realm-matched", "wallMs", "realmPool vs isolation off · wall time"),
    ...group("realm-matched", "peakPssMB", "realmPool vs isolation off · peak memory"),
    ...group("noisolate", "wallMs", "Isolation off · wall time"),
    ...group("noisolate", "peakPssMB", "Isolation off · peak memory"),
    ...group("vm", "wallMs", "vmForks · wall time")
  ];
}

/**
 * Plain sentences for the top of the page: wall time on the project pool, the DOM comparison,
 * then on realmPool against the project pool. A reference with nothing comparable is left out.
 */
export function summaryText(rows) {
  const sentence = (lead, view) => {
    const parts = ["happy-dom", "jsdom"].flatMap((reference) => {
      const counts = headline(projectRows(rows, view), reference, "wallMs");
      return counts.comparable
        ? [
            {
              reference,
              share: `${counts.win} of ${counts.comparable}`,
              typical: typicalText(counts.typical, "wallMs")
            }
          ]
        : [];
    });
    if (!parts.length) return [];
    const text = parts.map(
      ({ reference, share, typical }, index) =>
        `faster than ${referenceLabel(reference)} on ${share}${index ? "" : " comparable projects"}${typical ? ` (${typical})` : ""}`
    );
    return [`${lead} ${text.join(", and ")}.`];
  };
  return [
    ...sentence("With every DOM on the project's own pool, native-dom is", "main"),
    ...sentence(
      "With native-dom on realmPool, its default pool, and the others on the project's pool, it is",
      "realm"
    )
  ].join(" ");
}

/** How strongly to tint a cell: 1 (under 1.25×) to 5 (3× or more). */
export function cellStep(ratio) {
  const size = Math.max(ratio, 1 / ratio);
  return size < 1.25 ? 1 : size < 1.5 ? 2 : size < 2 ? 3 : size < 3 ? 4 : 5;
}

function githubMark(document) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute(
    "d",
    "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
  );
  svg.append(path);
  return svg;
}

export function slugOf(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function rowId(kind, name) {
  return `${kind}-${slugOf(name)}`;
}

// Projects with rows in the matrix of this kind.
function projectNames(rows, kind) {
  return [
    ...new Set(
      matrixGroups(rows, kind).flatMap((group) =>
        projectRows(rows, group.view).map(({ project }) => project)
      )
    )
  ];
}

/**
 * A run's recorded failures by project, in the projects' order: what failed in runs that still
 * counted, with the side and how many of its runs had it.
 */
export function failureGroups(run) {
  return (run.projects ?? [])
    .filter(({ failures }) => Array.isArray(failures) && failures.length)
    .map(({ name, kind, failures }) => ({
      project: kind === "browser" ? `${name} (browser)` : name,
      failures
    }));
}

export function failureSummary(groups) {
  // A side reads "native-dom, project pool", or only the DOM: count by DOM, native-dom first.
  const byDom = new Map([["native-dom", 0]]);
  for (const { side } of groups.flatMap(({ failures }) => failures)) {
    const dom = side.split(",")[0];
    byDom.set(dom, (byDom.get(dom) ?? 0) + 1);
  }
  const total = [...byDom.values()].reduce((sum, count) => sum + count, 0);
  if (!total) return "";
  const sides = [...byDom].map(([dom, count]) => `${count || "none"} in ${dom}`);
  return `${total} test ${total === 1 ? "failure" : "failures"}: ${sides.join(", ")}`;
}

const zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" });
const zoneName = (date) =>
  zone.formatToParts(date).find(({ type }) => type === "timeZoneName")?.value ?? "";

const failures = `${repo}/tree/main/benchmarks/realworld-known-failures`;

export function renderDashboard(root, feed) {
  placeInfo(root.ownerDocument);
  const get = (selector) => root.querySelector(selector);
  const create = (tag, text, className) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const link = (text, href) => Object.assign(create("a", text), { href });
  const option = (value, text) => Object.assign(create("option", text), { value });
  const swatch = (side) => {
    const mark = create("span", undefined, `swatch side-${side}`);
    mark.setAttribute("aria-hidden", "true");
    return mark;
  };
  // "<kind>:<name>" to the project's pinned repo, written in by the site build.
  let repoLinks = {};
  try {
    repoLinks = JSON.parse(
      root.ownerDocument.getElementById("project-repos")?.textContent.trim() || "{}"
    );
  } catch {}
  const runSelect = get("#run");
  const filter = get("#project");
  let runs = [];
  let run;
  // A run picked by number in the URL (?run=13), applied once the feed has it.
  let linkedRun = new URL(root.ownerDocument.location.href).searchParams.get("run");
  // Per table: the column to sort by, as "<group index>:<reference>", and the direction.
  const sorting = {};
  // The metric both tables show; the URL keeps it (?metric=memory) so a link opens the same view.
  let metric = metricFromUrl(root.ownerDocument.location.href);
  const metricInputs = [...root.querySelectorAll('input[name="metric"]')];
  function setMetric(next) {
    metric = next;
    for (const input of metricInputs) input.checked = input.value === metric;
    // Column indexes differ per metric, so a kept sort key would point at another column.
    for (const kind of Object.keys(sorting)) delete sorting[kind];
    const url = new URL(root.ownerDocument.location.href);
    const name = Object.keys(tableMetrics).find((key) => tableMetrics[key] === metric);
    if (metric === "wallMs") url.searchParams.delete("metric");
    else url.searchParams.set("metric", name);
    root.ownerDocument.defaultView?.history.replaceState(null, "", url);
  }
  for (const input of metricInputs) {
    input.checked = input.value === metric;
    input.addEventListener("change", () => {
      if (!input.checked) return;
      setMetric(input.value);
      if (run) renderRows();
    });
  }
  const showDiagnostics = get("#diagnostics");
  const pageUrl = new URL(root.ownerDocument.location.href);
  showDiagnostics.checked = pageUrl.searchParams.get("diagnostics") === "1";
  showDiagnostics.addEventListener("change", () => {
    const url = new URL(root.ownerDocument.location.href);
    if (showDiagnostics.checked) url.searchParams.set("diagnostics", "1");
    else url.searchParams.delete("diagnostics");
    root.ownerDocument.defaultView?.history.replaceState(null, "", url);
    if (run) renderRows();
  });
  const open = new Set();
  // The project row the URL hash points at, as "<kind>-<slug>", e.g. "suite-vueuse".
  let target;

  function update(nextFeed) {
    keepFocus(root.ownerDocument, () => show(nextFeed));
  }

  // What the results were last drawn from: the shown run and the runs its trends look back on.
  let drawn;
  let drawnExperiments;
  const drawnFrom = () => JSON.stringify(runs.filter(({ number }) => number <= run.number));

  function show(nextFeed) {
    // Drawing again closes nothing the reader opened, but skip it when nothing changed.
    const experiments = JSON.stringify(nextFeed.experiments ?? []);
    if (experiments !== drawnExperiments) {
      drawnExperiments = experiments;
      renderExperiments(get("#build-comparisons"), nextFeed.experiments, { create, link });
    }
    runs = orderedRuns(nextFeed.runs);
    const directory = get(".directory");
    if (!runs.length) {
      directory.open = true;
      get("#message").classList.remove("is-loading");
      get("#results").hidden = true;
      get("#message").hidden = false;
      get("#message").replaceChildren(
        "No results published yet. ",
        link("Check the current run", `${repo}/actions/workflows/benchmark.yml`),
        "."
      );
      return;
    }
    const labels = runs.map((run) =>
      [
        `#${run.number}`,
        shortDate.format(new Date(run.publishedAt)),
        !run.full && "targeted",
        isEmpty(run) && "no results",
        run.inProgress && (isLive(run, Date.now(), runs) ? "in progress" : "partial")
      ]
        .filter(Boolean)
        .join(" · ")
    );
    // New options would close the open list, so only when they differ.
    if (labels.join("\n") !== [...runSelect.options].map(({ text }) => text).join("\n"))
      runSelect.replaceChildren(...runs.map((run, index) => option(String(run.id), labels[index])));
    // The shown run can leave the feed while the page is open: say so, as for an old link.
    if (run && !runs.some(({ id }) => id === run.id)) linkedRun ??= String(run.number);
    // The run in the URL, then the one already shown: a refresh never moves the reader.
    const linked = linkedRun && runs.find(({ number }) => String(number) === linkedRun);
    if (linked) linkedRun = undefined;
    run = linked || runs.find(({ id }) => id === run?.id) || defaultRun(runs);
    runSelect.value = String(run.id);
    // Opened only while there were no results to show.
    if (!get("#message").hidden) directory.open = false;
    const measured = runs.filter((run) => !isEmpty(run));
    const updated = new Date(Math.max(...(measured.length ? measured : runs).map(lastUpdate)));
    const time = create("time", `${shortDate.format(updated)} ${zoneName(updated)}`.trim());
    time.dateTime = updated.toISOString();
    get("#updated").replaceChildren("Updated ", time);
    get(".schedule").classList.add("is-known");
    get("#updated").title = "Every time on this page is in your time zone";
    renderNotice();
    if (drawnFrom() !== drawn) renderRun();
    get("#message").hidden = true;
    get("#results").hidden = false;
  }

  const scoreTitles = { wallMs: "Wall time", peakPssMB: "Peak memory", ownCostMs: "DOM + setup" };

  // The comparisons the page leads with, in the matrix's order; diagnostics fold away below them.
  const scoreGroups = [
    ["Same test pool", "main", ["happy-dom", "jsdom"]],
    ["Same test pool", "browser", ["chromium"]],
    ["native-dom's default pool", "realm", ["happy-dom", "jsdom"]],
    ["native-dom's default pool", "browser-realm", ["chromium"]],
    ["realmPool vs isolation off", "realm-matched", ["happy-dom", "jsdom"]],
    ["Isolation off", "noisolate", ["happy-dom", "jsdom"]],
    ["vmForks", "vm", ["happy-dom", "jsdom"]]
  ];
  const diagnosticPools = new Set(["realmPool vs isolation off", "Isolation off", "vmForks"]);
  const scoreBlurbs = {
    "Same test pool":
      "native-dom, happy-dom and jsdom all run in the project's own test pool, so only the DOM differs.",
    "native-dom's default pool":
      "native-dom runs in realmPool, its default; happy-dom and jsdom stay in the project's pool. What switching gets you: part of the gain is the pool, not the DOM.",
    "realmPool vs isolation off":
      "happy-dom and jsdom run with Vitest's isolation off. Shows what realmPool's isolation costs, not a DOM loss. Few suites can run this way.",
    "Isolation off": "Every DOM runs with Vitest's isolation off. Few suites can.",
    vmForks: "Every DOM on Vitest's vmForks pool."
  };
  const toneOf = (typical) =>
    typical === undefined || Math.abs(Math.log(typical)) < Math.log(evenBand)
      ? "even"
      : typical > 1
        ? "win"
        : "loss";
  // "1.19× faster", or "about even", for a typical ratio.
  const typicalWords = (typical, metric) => {
    const words = metricText[metric];
    if (toneOf(typical) === "even") return ["≈ 1×", "about even"];
    return typical > 1 ? [ratioText(typical), words.less] : [ratioText(1 / typical), words.more];
  };

  // One comparison against one reference: the typical wall-time ratio large, how many projects
  // native-dom wins as a bar, then memory and DOM + setup as smaller lines.
  function scoreTile(view, reference, diagnostic) {
    const tile = create("article", undefined, "tile");
    const title = create("h4");
    title.append(swatch(reference), `vs ${referenceLabel(reference)}`);
    tile.append(title);
    const projects = projectRows(run.rows, view);
    // Memory and DOM + setup lines, each on its own comparable projects, whatever wall time has.
    const more = create("dl", undefined, "tile-more");
    for (const metric of ["peakPssMB", "ownCostMs"]) {
      const counts = headline(projects, reference, metric);
      if (!counts.comparable) continue;
      const tone = toneOf(counts.typical);
      const [ratio] = typicalWords(counts.typical, metric);
      const value = create("dd", undefined, `is-${diagnostic ? "neutral" : tone}`);
      // The term already names the metric, so "less" or "more" is enough.
      value.append(
        create("strong", ratio),
        tone === "even" ? "" : counts.typical > 1 ? " less" : " more",
        create("span", ` · wins ${counts.win} of ${counts.comparable}`, "tile-of")
      );
      value.title = `${metricText[metric].win} than ${referenceLabel(reference)} on ${counts.win} of ${counts.comparable} comparable projects; ${counts.even} even, ${counts.loss} ${metricText[metric].more}, ${counts.invalid} not comparable.`;
      more.append(create("dt", scoreTitles[metric]), value);
    }
    const wall = headline(projects, reference, "wallMs");
    if (!wall.comparable) {
      tile.classList.add("is-empty");
      tile.append(
        create(
          "p",
          wall.invalid
            ? `Wall time: ${wall.invalid} measured, none comparable`
            : "Wall time: not measured",
          "tile-empty"
        )
      );
      if (more.children.length) tile.append(more);
      return tile;
    }
    tile.classList.add(`is-${diagnostic ? "neutral" : toneOf(wall.typical)}`);
    const [ratio, word] = typicalWords(wall.typical, "wallMs");
    const big = create("p", undefined, "tile-big");
    big.append(create("strong", ratio), ` ${word}`);
    big.title = `Median wall-time ratio over ${wall.comparable} comparable projects`;
    tile.append(create("p", "Wall time", "tile-metric"), big);
    // The bar and the count line list the same parts in the same order: wins, ties, losses.
    const parts = [
      ["win", `faster on ${wall.win} of ${wall.comparable}`],
      ["even", `${wall.even} even`],
      ["loss", `${wall.loss} slower`]
    ].filter(([kind]) => wall[kind]);
    const bar = create("div", undefined, "tile-bar");
    bar.setAttribute("aria-hidden", "true");
    for (const [kind] of parts) {
      const part = create("span", undefined, `part is-${kind}`);
      part.style.flexGrow = String(wall[kind]);
      bar.append(part);
    }
    tile.append(bar);
    const count = create("p", undefined, "tile-count");
    const items = parts.map(([, text]) => text);
    if (!wall.win) items.unshift(`faster on 0 of ${wall.comparable}`);
    if (wall.invalid) items.push(`${wall.invalid} not comparable`);
    // Each item stays on one line; the list wraps between items.
    items.forEach((text, index) => {
      if (index) count.append(" · ");
      count.append(create("span", text, "tile-item"));
    });
    tile.append(count);
    if (more.children.length) tile.append(more);
    tile.title = `Wall time: faster than ${referenceLabel(reference)} on ${wall.win} of ${wall.comparable} comparable projects; ${wall.even} even, ${wall.loss} slower. ${wall.invalid} not comparable and ${wall.missing} not measured are left out.`;
    return tile;
  }

  function renderScorecard() {
    const lines = scoreGroups.flatMap(([pool, view, references]) =>
      references
        .filter((reference) =>
          projectRows(run.rows, view).some((project) => project.pairs[reference])
        )
        .map((reference) => [pool, view, reference])
    );
    const names = [...new Set(lines.map(([pool]) => pool))];
    const group = (pool) => {
      const diagnostic = diagnosticPools.has(pool);
      const box = create("section", undefined, "glance-group");
      const head = create("div", undefined, "glance-head");
      head.append(create("h3", pool));
      const about = [create("p", scoreBlurbs[pool])];
      // Which pools "the project's pool" means in this run, most common first.
      if (pool === "Same test pool") {
        // Each project counts once, under the pool its rows name.
        const byProject = new Map();
        for (const project of projectRows(run.rows, "main"))
          if (project.pool && !byProject.has(project.project))
            byProject.set(project.project, project.pool);
        const counts = new Map();
        for (const used of byProject.values()) counts.set(used, (counts.get(used) ?? 0) + 1);
        const text = [...counts]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([used, count]) => `${used} ${count}`)
          .join(" · ");
        if (text) about.push(create("p", `Pools: ${text}.`));
        if (lines.some(([, view]) => view === "browser"))
          about.push(
            create(
              "p",
              "Browser projects compare native-dom in Vitest's threads pool with Playwright's Chromium, a whole browser."
            )
          );
      }
      head.append(...info(create, pool, `About ${pool}`, ...about));
      const row = create("div", undefined, "tile-row");
      row.append(
        ...lines
          .filter(([name]) => name === pool)
          .map(([, view, reference]) => scoreTile(view, reference, diagnostic))
      );
      box.append(head, row);
      return box;
    };
    const lead = names.filter((pool) => !diagnosticPools.has(pool)).map(group);
    const diagnostics = names.filter((pool) => diagnosticPools.has(pool));
    const parts = [...lead];
    if (diagnostics.length) {
      const fold = create("details", undefined, "glance-diagnostics");
      fold.open = diagnosticsOpen;
      fold.addEventListener("toggle", () => (diagnosticsOpen = fold.open));
      fold.append(create("summary", "Diagnostics"), ...diagnostics.map(group));
      parts.push(fold);
    }
    get("#scorecard .score-grid").replaceChildren(...parts);
    // Wide screens split the width between as many columns as the fullest row has tiles.
    const widest = Math.max(
      1,
      ...names.map((pool) => lines.filter(([name]) => name === pool).length)
    );
    get("#scorecard").style.setProperty("--tile-columns", String(widest));
    get("#scorecard").hidden = !lines.length;
    const summary = summaryText(run.rows);
    get("#summary").textContent = summary;
    get("#summary").hidden = !summary;
    const skipped = leftOutText(leftOut(run.rows));
    get("#left-out").replaceChildren();
    if (skipped)
      get("#left-out").append(
        skipped.short,
        ...info(
          create,
          "skipped",
          "About skipped tests",
          `${skipped.detail} `,
          link("Known failures", failures)
        )
      );
    get("#left-out").hidden = !skipped;
  }
  // The diagnostics fold stays as the reader left it across runs.
  let diagnosticsOpen = false;

  function cell(pair, group, reference, project) {
    const td = create("td", undefined, "cell");
    if (!pair) {
      td.classList.add("is-absent");
      td.append(create("span", "–", "chip"));
      td.title = `${referenceLabel(reference)} did not run for ${project.project}`;
      return td;
    }
    const { metric } = group;
    const result = verdict(pair, metric);
    td.classList.add(`is-${result.kind}`);
    const native = format(pair.native?.[metric], metric);
    const other = format(pair.other?.[metric], metric);
    const lines = [`${project.project} · ${group.title}${group.note ? ` (${group.note})` : ""}`];
    lines.push(`native-dom ${native} · ${referenceLabel(reference)} ${other}`);
    if (result.kind === "invalid") {
      td.append(create("span", "n/c", "chip"));
      lines.push(`Not comparable: ${result.reasons.join("; ")}`);
    } else if (result.ratio === undefined) {
      td.append(create("span", "–", "chip"));
      lines.push("Not measured");
    } else {
      const size = result.ratio >= 1 ? result.ratio : 1 / result.ratio;
      const mark = result.kind === "even" ? "≈" : result.kind === "win" ? "▲" : "▼";
      td.classList.add(`step-${cellStep(result.ratio)}`);
      td.append(
        create("span", `${result.indicative ? "~" : ""}${mark} ${ratioText(size)}`, "chip")
      );
      lines.push(verdictText(result, reference, metric));
      if (result.indicative) lines.push("Less certain: one round, or no noise check");
    }
    td.title = lines.join("\n");
    return td;
  }

  function details(project, groups, span, kind, close) {
    const tr = create("tr", undefined, "details");
    const td = create("td");
    td.colSpan = span;
    const grid = create("div", undefined, "details-grid");
    for (const group of groups) {
      const entry = group.projects.get(project.project);
      if (!entry) continue;
      const values = [["native-dom", entry.native]].concat(
        group.references.map((reference) => [reference, entry.pairs[reference]?.other])
      );
      const measured = values.map(([, measure]) => measure?.[group.metric]).filter(positive);
      // Large suites skip the CPU profiles, so they have no DOM + setup to show.
      if (!measured.length) continue;
      const max = Math.max(...measured);
      const box = create("div", undefined, "detail");
      box.append(create("h3", group.title));
      for (const [side, measure] of values) {
        const value = measure?.[group.metric];
        const line = create("div", undefined, "detail-line");
        const bar = create("span", undefined, `detail-bar side-${side}`);
        bar.style.width = positive(value) ? `${(value / max) * 100}%` : "0";
        const label = create("span", referenceLabel(side), "detail-name");
        const figure = create("span", format(value, group.metric), "detail-value");
        const range = wallRange(measure);
        if (group.metric === "wallMs" && range && entry.rounds > 1)
          figure.title = `${(range[0] / 1000).toFixed(2)}–${(range[1] / 1000).toFixed(2)} s over ${entry.rounds} rounds`;
        const track = create("span", undefined, "detail-track");
        track.append(bar);
        line.append(label, track, figure);
        box.append(line);
      }
      for (const reference of group.references) {
        const result = verdict(entry.pairs[reference], group.metric);
        if (result.kind === "invalid")
          box.append(
            create(
              "p",
              `${referenceLabel(reference)} not comparable: ${result.reasons.join("; ")}`,
              "detail-reason"
            )
          );
      }
      grid.append(box);
    }
    const meta = create("p", undefined, "detail-meta");
    const first = groups.map((group) => group.projects.get(project.project)).find(Boolean);
    const left = excludedText(first?.excluded);
    const bits = [];
    if (left) bits.push(left.detail);
    if (first?.parts > 1)
      bits.push(`Split into ${first.parts} parts: wall time is their sum, peak memory the largest`);
    const versions = groups
      .flatMap((group) =>
        group.references.map((reference) => [
          reference,
          group.projects.get(project.project)?.pairs[reference]?.other?.domVersion
        ])
      )
      .filter(([, version]) => version);
    const unique = [...new Map(versions).entries()];
    if (unique.length)
      bits.push(
        `Versions: ${unique.map(([reference, version]) => `${referenceLabel(reference)} ${version}`).join(", ")}`
      );
    const machine = machineText(first);
    if (machine) bits.push(machine);
    meta.append(bits.join(" · "));
    const profiles = profilesLink(run, project, "main");
    if (profiles) {
      if (bits.length) meta.append(" · ");
      meta.append(link("CPU profiles ↓", profiles));
    }
    td.append(grid);
    const breakdown = cpuBreakdownPath(run, project.project, kind);
    if (breakdown) {
      const box = create("section", undefined, "cpu");
      renderCpuBreakdown(box, breakdown, create);
      td.append(box);
    }
    td.append(meta);
    if (close) {
      const button = create("button", `Close ${project.project}`, "details-close");
      button.type = "button";
      button.addEventListener("click", close);
      td.append(button);
    }
    tr.append(td);
    return tr;
  }

  function renderMatrix(kind) {
    const section = get(`#${kind}-matrix`);
    // Every metric's groups feed a project's opened details; the columns show the chosen metric.
    const allGroups = matrixGroups(run.rows, kind).map((group) => {
      const rows = projectRows(run.rows, group.view);
      return {
        ...group,
        projects: new Map(rows.map((project) => [project.project, project])),
        references: referencesIn(rows)
      };
    });
    const inMetric = allGroups.filter((group) => group.metric === metric);
    // Few projects opt in to the diagnostics, so their columns are mostly empty: shown on request.
    const leading = inMetric.filter((group) => !diagnosticViews.has(group.view));
    const groups = showDiagnostics.checked || !leading.length ? inMetric : leading;
    const query = searchKey(filter.value);
    const names = [...new Set(groups.flatMap((group) => [...group.projects.keys()]))].filter(
      (name) => searchKey(name).includes(query)
    );
    section.hidden = allGroups.length === 0;
    const table = section.querySelector("table");
    let empty = section.querySelector(".metric-empty");
    if (!empty) {
      empty = create("p", undefined, "metric-empty");
      section.querySelector(".section-head").after(empty);
    }
    const label = { wallMs: "wall time", peakPssMB: "peak memory", ownCostMs: "DOM + setup" }[
      metric
    ];
    empty.textContent = groups.length
      ? `No projects here match “${filter.value.trim()}”.`
      : `No ${label} figures for these projects.`;
    empty.hidden = names.length > 0 || allGroups.length === 0;
    section.querySelector(".scroller").hidden = names.length === 0;
    if (!names.length) return 0;

    const skips = new Map(
      leftOut(run.rows)
        .projects.filter((entry) => entry.kind === kind && entry.large)
        .map((entry) => [entry.project, entry])
    );
    const columns = groups.flatMap((group, index) =>
      group.references.map((reference) => ({ group, index, reference }))
    );
    const keys = columns.map(({ index, reference }) => `${index}:${reference}`);
    const { key: sortKey, ascending } = keys.includes(sorting[kind]?.key)
      ? sorting[kind]
      : { key: keys[0], ascending: false };
    const ratioAt = (name, key) => {
      const column = columns.find(({ index, reference }) => `${index}:${reference}` === key);
      const pair = column?.group.projects.get(name)?.pairs[column.reference];
      return pair ? verdict(pair, column.group.metric).ratio : undefined;
    };
    // Projects with a comparable value in the sort column first; the rest by the first column
    // they have a value in.
    const rank = (name) => {
      const own = ratioAt(name, sortKey);
      if (own !== undefined) return [2, Math.log(own)];
      for (const { index, reference } of columns) {
        const ratio = ratioAt(name, `${index}:${reference}`);
        if (ratio !== undefined) return [1, Math.log(ratio)];
      }
      return [0, 0];
    };
    names.sort((left, right) => {
      const [a, b] = [rank(left), rank(right)];
      // Only the sorted column turns round: projects without a value in it stay last.
      const order = ascending && a[0] === 2 ? a[1] - b[1] : b[1] - a[1];
      return b[0] - a[0] || order || left.localeCompare(right);
    });

    const top = create("tr");
    const corner = create("th", "Project");
    corner.rowSpan = 2;
    corner.scope = "col";
    corner.className = "sticky";
    top.append(corner);
    const sub = create("tr");
    groups.forEach((group) => {
      // The switch above the tables names the metric, so it is only read out here.
      const [pool, metric] = group.title.split(" · ");
      const th = create(
        "th",
        pool,
        `group${group.endToEnd ? " is-e2e" : ""}${group.view === "realm-matched" ? " is-diagnostic" : ""}`
      );
      if (metric) th.append(create("span", ` ${metric}`, "sr-only"));
      th.colSpan = group.references.length;
      th.scope = "colgroup";
      if (group.note) th.append(create("span", group.note, "secondary"));
      th.title = views[group.view].description;
      top.append(th);
    });
    for (const { group, index, reference } of columns) {
      const key = `${index}:${reference}`;
      const th = create(
        "th",
        undefined,
        `ref${key === sortKey ? ` is-sorted${ascending ? " is-ascending" : ""}` : ""}${reference === group.references[0] ? " first" : ""}`
      );
      th.scope = "col";
      const button = create("button", undefined, "sort");
      button.type = "button";
      button.append(swatch(reference), referenceLabel(reference));
      button.title = `Sort by ${group.title} vs ${referenceLabel(reference)}`;
      button.addEventListener("click", () => {
        // Best for native-dom first; the sorted column's header turns the order round.
        sorting[kind] = { key, ascending: key === sortKey && !ascending };
        keepFocus(root.ownerDocument, () => renderMatrix(kind));
      });
      th.setAttribute(
        "aria-sort",
        key === sortKey ? (ascending ? "ascending" : "descending") : "none"
      );
      th.append(button);
      sub.append(th);
    }
    // The chosen metric against every reference over the recent full runs, when there are any.
    const history = trendRuns(runs, run);
    const showTrend = history.length > 1;
    if (showTrend) {
      const th = create("th", "Trend", "group trend-head");
      th.rowSpan = 2;
      th.scope = "col";
      th.append(create("span", `last ${history.length} runs`, "metric"));
      top.append(th);
    }
    table.tHead.replaceChildren(top, sub);
    // Fixed columns line both tables up; with the diagnostics there are too many to share a width.
    const wide = groups.length > leading.length && leading.length > 0;
    table.classList.toggle("is-fixed", !wide);
    table.style.setProperty("--columns", String(columns.length));
    // A comparison with one reference needs its column wide enough for the comparison's name.
    const lone = groups.some(({ references }) => references.length === 1);
    table.style.setProperty("--column", lone ? "11rem" : "6.9rem");
    table.querySelector("colgroup")?.remove();
    const cols = create("colgroup");
    cols.append(create("col", undefined, "col-name"));
    for (const _ of columns) cols.append(create("col"));
    if (showTrend) cols.append(create("col", undefined, "col-trend"));
    table.tHead.before(cols);

    const body = [];
    const flips = new Map();
    for (const name of names) {
      const id = rowId(kind, name);
      const tr = create("tr", undefined, `project-row${id === target ? " is-target" : ""}`);
      tr.id = id;
      const th = create("th", undefined, "sticky");
      th.scope = "row";
      const title = create("span", undefined, "row-name");
      const toggle = create("button", name, "expand");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", String(open.has(`${kind}:${name}`)));
      // Opens or closes the project; closing from below brings its row back into view.
      const flip = (fromBelow = false) => {
        const key = `${kind}:${name}`;
        if (open.has(key)) open.delete(key);
        else open.add(key);
        renderMatrix(kind);
        const row = root.ownerDocument.getElementById(id);
        row?.querySelector(".expand")?.focus({ preventScroll: true });
        if (fromBelow && row && row.getBoundingClientRect().top < 0)
          row.scrollIntoView({ block: "start" });
      };
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        flip();
      });
      // The whole row opens it, apart from its links and while text is being selected.
      tr.addEventListener("click", (event) => {
        if (event.target.closest("a, button, .trend-chart")) return;
        if (root.ownerDocument.getSelection()?.toString()) return;
        flip();
      });
      flips.set(id, flip);
      const anchor = link("#", `#${id}`);
      anchor.className = "permalink";
      anchor.title = `Link to ${name}`;
      anchor.setAttribute("aria-label", `Link to ${name}`);
      anchor.addEventListener("click", () => {
        const url = new URL(`#${id}`, root.ownerDocument.location.href).href;
        root.ownerDocument.defaultView?.navigator.clipboard?.writeText(url).catch(() => {});
      });
      const links = create("span", undefined, "row-links");
      title.append(toggle, links);
      const repoUrl = repoLinks[`${kind}:${name}`];
      if (repoUrl?.startsWith("https://github.com/")) {
        const repoLink = link("", repoUrl);
        repoLink.className = "row-repo";
        repoLink.title = `${name} on GitHub, at the tested commit`;
        repoLink.setAttribute("aria-label", repoLink.title);
        repoLink.append(githubMark(root.ownerDocument));
        links.append(repoLink);
      }
      links.append(anchor);
      th.append(title);
      const first = groups.map((group) => group.projects.get(name)).find(Boolean);
      const own = groups.find((group) => !group.endToEnd && group.view !== "realm-matched");
      const pool = own?.projects.get(name)?.pool ?? first?.pool;
      // Pool and, when some comparisons don't count, the main reason, on one line.
      const reasons = new Map();
      for (const { group, reference } of columns) {
        const result = verdict(group.projects.get(name)?.pairs[reference], group.metric);
        if (result.kind === "invalid")
          for (const reason of result.reasons) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      }
      const meta = create("span", pool, "secondary row-meta");
      const skip = skips.get(name);
      if (skip) {
        const note = create("span", `${sharePercent(skip.share)} skipped`, "row-warn");
        note.title = `${grouped(skip.skipped)} of ${grouped(skip.skipped + skip.ran)} tests are skipped on every DOM because native-dom fails them`;
        meta.append(pool ? " · " : "", note);
      }
      if (reasons.size) {
        const top = [
          ...new Set(
            [...reasons.entries()]
              .sort((a, b) => b[1] - a[1])
              .map(([reason]) => reason.replace(/ \(.*\)$/, ""))
          )
        ];
        const note = create("span", `⚠ ${shortReason(top[0])}`, "row-warn");
        note.title = [...reasons.keys()].join("\n");
        meta.append(meta.textContent ? " · " : "", note);
      }
      if (meta.textContent) th.append(meta);
      tr.append(th);
      // A project with nothing comparable in any column gets one line saying why, not a row of
      // "n/c" chips.
      const anyRatio = columns.some(
        ({ group, reference }) =>
          verdict(group.projects.get(name)?.pairs[reference], group.metric).ratio !== undefined
      );
      if (!anyRatio) {
        const td = create("td", undefined, "cell-none first");
        td.colSpan = columns.length;
        const top = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        // Measured in some metric, just not this one: say that rather than "not measured".
        const elsewhere = allGroups.some(
          ({ projects, references, metric: other }) =>
            other !== metric &&
            references.some(
              (reference) =>
                verdict(projects.get(name)?.pairs[reference], other).ratio !== undefined
            )
        );
        const label = { wallMs: "wall time", peakPssMB: "peak memory", ownCostMs: "DOM + setup" }[
          metric
        ];
        td.textContent = top
          ? `Not comparable: ${top.replace(/ \(.*\)$/, "")}`
          : elsewhere
            ? `No ${label} figures for this project`
            : "Not measured in this run";
        td.title = [...reasons.keys()].join("\n");
        tr.append(td);
      } else
        for (const { group, reference } of columns) {
          const project = group.projects.get(name);
          const td = cell(project?.pairs[reference], group, reference, { project: name });
          if (reference === group.references[0]) td.classList.add("first");
          // The isolation-off diagnostic is shaded neutral: its "slower" is the cost of
          // isolation, not a loss to another DOM.
          if (group.view === "realm-matched") td.classList.add("is-diagnostic");
          tr.append(td);
        }
      if (showTrend) {
        const lines = groups[0].references.map((reference) => ({
          reference,
          points: series(history, kind, name, reference, metric)
        }));
        const td = create("td", undefined, "trend");
        td.append(trendChart(root.ownerDocument, lines, scoreTitles[metric], create, name));
        tr.append(td);
      }
      body.push(tr);
      if (open.has(`${kind}:${name}`))
        body.push(
          details(
            { project: name },
            allGroups,
            columns.length + 1 + (showTrend ? 1 : 0),
            kind,
            () => flips.get(id)?.(true)
          )
        );
    }
    hideTrendTip();
    table.tBodies[0].replaceChildren(...body);
    return names.length;
  }

  // A table wider than its box gets a fading right edge until it is scrolled to the end.
  function markScroll(scroller) {
    const update = () => {
      const more = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 2;
      scroller.classList.toggle("has-more", more);
    };
    if (!scroller.dataset.watched) {
      scroller.dataset.watched = "1";
      scroller.addEventListener("scroll", update, { passive: true });
      root.ownerDocument.defaultView?.addEventListener("resize", update);
    }
    update();
  }

  function renderRows() {
    renderScorecard();
    const context = { run, runs, create, link, swatch, document: root.ownerDocument };
    renderChanges(get("#changes"), context);
    renderDrift(get("#drift"), context);
    const shown = renderMatrix("suite") + renderMatrix("browser");
    get("#diagnostics-toggle").hidden = !run.rows.some(({ group }) => diagnosticViews.has(group));
    for (const scroller of root.querySelectorAll(".matrix-scroller")) markScroll(scroller);
    for (const anchor of root.querySelectorAll(".sections a"))
      anchor.hidden = get(anchor.getAttribute("href"))?.hidden ?? true;
    // A filter that matches nothing gets one message in place of both tables.
    const query = filter.value.trim();
    const unmatched = Boolean(query) && !shown && run.rows.length > 0;
    if (unmatched) for (const kind of ["suite", "browser"]) get(`#${kind}-matrix`).hidden = true;
    // A table already saying it has no figures for the metric needs no second message.
    const metricEmpty = [...root.querySelectorAll(".metric-empty")].some((note) => !note.hidden);
    get("#no-rows").textContent =
      run.inProgress && !run.rows.length
        ? "No project has published measurements yet."
        : query
          ? `No projects match “${query}”.`
          : "No projects in this run.";
    get("#no-rows").hidden = shown > 0 || (metricEmpty && !unmatched);
  }

  function renderNotice() {
    const notice = get("#notice");
    const parts = runNotice(runs, run).map((part) => {
      if (typeof part === "string") return part;
      const url = new URL(root.ownerDocument.location.href);
      url.searchParams.set("run", String(part.run.number));
      const anchor = link(part.text, url.href);
      anchor.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        selectRun(part.run);
        runSelect.focus({ preventScroll: true });
      });
      return anchor;
    });
    // The feed keeps only the newest full runs, so an old link can name one that is gone.
    if (/^\d+$/.test(linkedRun ?? ""))
      parts.unshift(
        `Run #${linkedRun} isn't in this page's history. Showing run #${run.number}.`,
        parts.length ? " " : ""
      );
    // It is announced when it changes, so leave it alone when it doesn't.
    const text = parts.map((part) => part.textContent ?? part).join("");
    if (notice.textContent !== text || notice.dataset.url !== root.ownerDocument.location.href)
      notice.replaceChildren(...parts);
    notice.dataset.url = root.ownerDocument.location.href;
    notice.hidden = !parts.length;
  }

  function renderRun() {
    drawn = drawnFrom();
    const missing = run.projects.filter(({ reported }) => !reported);
    const got = run.projects.length - missing.length;
    const finished = finishedProjects(run);
    const failed = run.projects.filter(({ status }) => status === "failure").length;
    const progress = run.inProgress
      ? `${finished} of ${run.projects.length} projects finished`
      : `${got} of ${run.projects.length} projects reported`;
    const revision = encodeURIComponent(run.nativeCommit);
    get("#coverage").replaceChildren(
      `${progress}${failed ? ` · ${failed} failed` : ""} · native-dom `,
      link(
        run.nativeCommit.slice(0, 8),
        `https://github.com/Dunqing/native-dom/commit/${revision}`
      ),
      run.nodeVersions?.length
        ? ` · Node ${run.nodeVersions.map((version) => version.replace(/^v/, "")).join(", ")} · `
        : " · ",
      link(
        "Actions run",
        `${repo}/actions/runs/${encodeURIComponent(run.id)}/attempts/${encodeURIComponent(run.attempt)}`
      )
    );
    const details = run.projects.filter(
      ({ status, reported }) => !reported || status === "failure"
    );
    get("#missing").hidden = details.length === 0;
    const buckets = new Map();
    for (const { name, kind, status, reported } of details) {
      const label =
        status === "failure"
          ? reported
            ? "Failed, partial results"
            : "Failed"
          : run.inProgress && !status
            ? "Pending"
            : "No measurements";
      buckets.set(label, [
        ...(buckets.get(label) ?? []),
        kind === "browser" ? `${name} (browser)` : name
      ]);
    }
    const noResults = details.length - failed;
    get("#missing summary").textContent = [
      failed && `${failed} failed`,
      noResults &&
        `${noResults} ${run.inProgress ? "pending or with no results" : "with no results"}`
    ]
      .filter(Boolean)
      .join(", ");
    get("#missing-projects").replaceChildren(
      ...[...buckets].map(([label, names]) => {
        const line = create("li");
        line.append(create("strong", `${label}: `), names.join(", "));
        return line;
      })
    );
    const groups = failureGroups(run);
    get("#failures").hidden = groups.length === 0;
    get("#failures summary").textContent = failureSummary(groups);
    get("#failure-list").replaceChildren(
      ...groups.map(({ project, failures }) => {
        const item = create("li");
        item.append(create("strong", project));
        const list = create("ul");
        for (const { side, test, runs, of } of failures) {
          const line = create("li");
          line.append(`${side}, ${runs} of ${of} runs: `, create("code", test));
          list.append(line);
        }
        item.append(list);
        return item;
      })
    );
    renderRows();
  }

  function selectRun(next) {
    run = next;
    linkedRun = undefined;
    runSelect.value = String(run.id);
    open.clear();
    renderRun();
    // Keep the picked run in the URL so the page can be linked as shown.
    const url = new URL(root.ownerDocument.location.href);
    url.searchParams.set("run", String(run.number));
    root.ownerDocument.defaultView?.history.replaceState(null, "", url);
    renderNotice();
  }
  runSelect.addEventListener("change", () =>
    selectRun(runs.find(({ id }) => String(id) === runSelect.value))
  );
  filter.addEventListener("input", renderRows);

  // Open, highlight and scroll to the project the hash names, if this run has it.
  function followHash() {
    let hash;
    try {
      hash = decodeURIComponent(root.ownerDocument.location.hash.slice(1));
    } catch {
      return;
    }
    // A link to a section: the browser looked for it before the results were shown.
    const section = root.querySelector(`.sections a[href="#${CSS.escape(hash)}"]`);
    if (section) {
      const element = root.ownerDocument.getElementById(hash);
      if (element?.matches("details")) element.open = true;
      element?.scrollIntoView();
      return;
    }
    const match = /^(suite|browser)-(.+)$/.exec(hash);
    if (!match || !run) return;
    const [, kind, slug] = match;
    const name = projectNames(run.rows, kind).find((name) => slugOf(name) === slug);
    if (!name) return;
    // A project the shown metric has no figures for is in the wall-time table.
    const inMetric = matrixGroups(run.rows, kind, metric).some(({ view }) =>
      projectRows(run.rows, view).some(({ project }) => project === name)
    );
    if (!inMetric) setMetric("wallMs");
    target = hash;
    open.add(`${kind}:${name}`);
    if (!searchKey(name).includes(searchKey(filter.value))) filter.value = "";
    renderRows();
    root.ownerDocument.getElementById(hash)?.scrollIntoView({ block: "center" });
  }
  root.ownerDocument.defaultView?.addEventListener("hashchange", followHash);
  // Following a link to the section the URL already names changes no hash.
  root.addEventListener("click", (event) => {
    if (event.target.closest?.('a[href="#reading"]')) get("#reading").open = true;
  });
  update(feed);
  followHash();
  return update;
}

/**
 * The page's two tabs. The hash names one of them, or something inside the benchmarks; CSS hides
 * the other. They work from the start, whether or not the results have loaded.
 */
function followTabs(root) {
  const document = root.ownerDocument;
  const window = document.defaultView;
  const title = document.title;
  // #experiments is the tab's name in older links.
  const viewOf = (hash) =>
    /^#(build-comparisons|experiments)$/.test(hash) ? "builds" : "benchmarks";
  const show = (view) => {
    closeInfo(document);
    root.dataset.view = view;
    for (const tab of root.querySelectorAll(".tabs a"))
      if (viewOf(tab.hash) === view) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    document.title = view === "builds" ? `Build comparisons · ${title}` : title;
  };
  show(viewOf(document.location.hash));

  // Each history entry keeps how far down it was, so Back returns there. A new entry, from a link
  // or the address bar, has none: it opens at the top, or at what its hash names.
  const save = () => window.history.replaceState({ top: window.scrollY }, "");
  let timer;
  window.addEventListener("scroll", () => {
    clearTimeout(timer);
    timer = setTimeout(save, 200);
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest?.('a[href^="#"]')) save();
  });
  // Added before the results' own listener, which scrolls to what the hash names.
  window.addEventListener("hashchange", (event) => {
    const view = viewOf(document.location.hash);
    if (view === root.dataset.view) return;
    const top = window.history.state?.top;
    show(view);
    window.scrollTo(0, top ?? 0);
    if (top !== undefined) event.stopImmediatePropagation();
  });
}

async function start(root) {
  followTabs(root);
  let render;
  let last;
  let previousFeed;
  let live = false;
  async function refresh() {
    try {
      if (!document.hidden || !render) {
        // The public GitHub CDN can cache a URL for five minutes. Only use minute buckets
        // while a run is live; viewers share URLs instead of each bypassing the CDN.
        const interval = live ? 60_000 : 120_000;
        const response = await fetch(`${source}?window=${Math.floor(Date.now() / interval)}`);
        if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
        if (response.status === 404 && last) return;
        const text = response.ok ? await response.text() : '{"version":1,"runs":[]}';
        const feed = text === last ? previousFeed : JSON.parse(text);
        if (feed.version !== 1 || !Array.isArray(feed.runs))
          throw new Error("Unknown benchmark feed format");
        const active = feed.runs.some((run) => isLive(run, Date.now(), feed.runs));
        if (text !== last || active !== live) {
          if (render) render(feed);
          else render = renderDashboard(root, feed);
          last = text;
          previousFeed = feed;
          live = active;
        }
      }
    } catch {
      if (!render) {
        const message = root.querySelector("#message");
        message.textContent = "Could not load results. Reload, or check GitHub Actions.";
        message.classList.remove("is-loading");
        root.querySelector(".directory").open = true;
      }
    } finally {
      setTimeout(refresh, live ? 60_000 : 120_000);
    }
  }
  await refresh();
}

if (typeof document !== "undefined") void start(document.querySelector("#dashboard"));
