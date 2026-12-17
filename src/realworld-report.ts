// Summaries, comparisons and the printed report of real-world runs.

import { type OwnCostProfile } from "./realworld-own-cost.js";
import {
  type DomEnvironment,
  allDomEnvironments,
  defaultRoot,
  suites
} from "./realworld-suites.js";
import { options } from "./realworld-options.js";
import { type RunResult } from "./realworld-runner.js";

/** One CPU-profiled run of an --own-cost pass. */
export interface OwnCostRun extends OwnCostProfile {
  suite: string;
  workload?: RunResult["workload"];
  dom: DomEnvironment;
  index: number;
  wallMs: number;
  environmentMs?: number;
  /**
   * Tests that failed in the profiled run: only under the profiler, or, for a
   * DOM whose timed runs failed (then `failed`), as they did there.
   */
  failedTests?: string[];
  /**
   * How many failures `failedTests` stands for: one entry can name several unnamed failing
   * tests, and each unhandled error counts (benchmark-failures.ts).
   */
  failureCount?: number;
  /** How many tests and hooks timed out, when any did: each distorts the profile. */
  timeouts?: number;
  /** Known failures that ran in place and failed, as accepted. */
  acceptedFailures?: string[];
  /**
   * The run failed (a crash, unexpected failures with unhandled errors, or a
   * lost worker profile), or its DOM's timed runs failed; its readable
   * profiles are still reported.
   */
  failed?: true;
}

/** A suite's own cost under one DOM, from the timed and the profiled runs. */
export interface OwnCostSummary {
  /** Median summed environment setup time of the timed runs. */
  environmentMs: number;
  /** Median DOM-library CPU time of the profiled runs, outside environment setup. */
  domCpuMs: number;
  /** Median of the profiled runs' domSelfCpuMs. */
  domSelfCpuMs: number;
  /** Median worker on-CPU time of the profiled runs. */
  workerCpuMs: number;
  profiledRuns: number;
  /** environmentMs + domCpuMs. */
  ownCostMs: number;
  /**
   * A timed or profiled run of this DOM failed: its numbers are reported but
   * are not a result, and ratios and budgets leave them out.
   */
  failing?: true;
}

const summaryMetrics = [
  "wallMs",
  "peakPssMB",
  "peakProcessPssMB",
  "durationMs",
  "environmentMs",
  "transformMs",
  "setupMs",
  "importMs",
  "testsMs",
  "nativeDomSetupCount",
  "nativeDomSetupMs",
  "nativeDomPopulateGlobalMs",
  "nativeDomCreateWindowMs",
  "nativeDomHostCompatMs",
  "runtimeProfileCount",
  "runtimeWrappersCreated",
  "runtimeWrapperCacheHits",
  "runtimeWrapperDocumentHits"
] as const;

/** A suite's summaries under one DOM; `failing` as in OwnCostSummary. */
export type SuiteSummary = Partial<Record<(typeof summaryMetrics)[number], Summary>> & {
  failing?: true;
};

/** Whether a timed run failed: unexpected test failures, or the wrong environment. */
export function runFailed(result: Pick<RunResult, "exitCode" | "environmentError">): boolean {
  return result.exitCode !== 0 || Boolean(result.environmentError);
}

/**
 * Why a failed run leaves its DOM's own cost unmeasurable, or undefined when it
 * failed only on tests. A run that ran its whole suite and failed some tests
 * does the same work under the profiler, so a comparison still profiles its
 * DOM. A run that stopped early or ran the wrong environment would profile
 * an unknown part of the suite, or another DOM. A timed-out test or hook spends
 * its timeout in whatever it was waiting on (a busy DOM loop counts as DOM
 * time) and skips the rest of its hook's tests, so its profile isn't the
 * suite's work either.
 */
export function ownCostSkipReason(
  result: Pick<
    RunResult,
    "exitCode" | "environmentError" | "unhandledErrors" | "failedTests" | "timeouts"
  >
): string | undefined {
  if (result.environmentError) {
    return "it ran the wrong environment";
  }
  if (result.exitCode === null) {
    return "it was killed by a signal";
  }
  if (result.exitCode === 0) {
    return undefined;
  }
  if (result.unhandledErrors) {
    return "it had unhandled errors";
  }
  if (result.failedTests.length === 0) {
    return "it failed without failing tests (a crash)";
  }
  if (result.timeouts) {
    return `${result.timeouts} test(s) or hook(s) timed out`;
  }
  return undefined;
}

export interface Summary {
  count: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

export function summarizeOwnCost(
  results: RunResult[],
  runs: OwnCostRun[]
): Record<string, Partial<Record<DomEnvironment, OwnCostSummary>>> {
  const summaries: Record<string, Partial<Record<DomEnvironment, OwnCostSummary>>> = {};
  const median = (values: number[]) => summarize(values).median;
  for (const [label, profiled] of groupResults(runs)) {
    const [suite, dom] = splitSuiteLabel(label);
    // Environment setup from the timed runs, which the profiler does not slow
    // down; from the profiled runs when there were none.
    const timed = results
      .filter((result) => result.suite === suite && result.dom === dom)
      .map((result) => result.environmentMs)
      .filter((value): value is number => typeof value === "number");
    const environment = timed.length > 0 ? timed : profiled.map((run) => run.environmentMs ?? 0);
    const environmentMs = median(environment);
    const domCpuMs = median(profiled.map((run) => run.domCpuMs));
    summaries[suite] ??= {};
    summaries[suite][dom] = {
      environmentMs,
      domCpuMs,
      domSelfCpuMs: median(profiled.map((run) => run.domSelfCpuMs)),
      workerCpuMs: median(profiled.map((run) => run.workerCpuMs)),
      profiledRuns: profiled.length,
      ownCostMs: environmentMs + domCpuMs,
      ...(profiled.some((run) => run.failed) ||
      results.some((result) => result.suite === suite && result.dom === dom && runFailed(result))
        ? { failing: true as const }
        : {})
    };
  }
  return summaries;
}

export function printOwnCost(
  summaries: Record<string, Partial<Record<DomEnvironment, OwnCostSummary>>>
): void {
  const rows: string[][] = [];
  for (const [suite, byDom] of Object.entries(summaries)) {
    const native = byDom["native-dom"];
    for (const dom of allDomEnvironments) {
      const summary = byDom[dom];
      if (!summary) {
        continue;
      }
      rows.push([
        suite,
        dom,
        formatMs(summary.environmentMs),
        formatMs(summary.domCpuMs),
        formatMs(summary.domSelfCpuMs),
        formatMs(summary.workerCpuMs),
        `${formatMs(summary.ownCostMs)}${summary.failing ? " failing" : ""}`,
        native && dom !== "native-dom" && native.ownCostMs > 0
          ? summary.failing || native.failing
            ? "failing"
            : `${(summary.ownCostMs / native.ownCostMs).toFixed(2)}x`
          : ""
      ]);
    }
  }
  if (rows.length > 0) {
    printTable(
      [
        "suite",
        "dom",
        "env setup",
        "dom cpu",
        "dom self cpu",
        "worker cpu",
        "own cost",
        "vs native"
      ],
      rows
    );
  }
}

export function formatOwnCostRun(profile: OwnCostProfile): string {
  return [
    "own cost profile:",
    `workers=${profile.workerProfiles}`,
    `workerCpu=${formatMs(profile.workerCpuMs)}`,
    `envSetupCpu=${formatMs(profile.environmentSetupCpuMs)}`,
    `domCpu=${formatMs(profile.domCpuMs)}`,
    `domSelfCpu=${formatMs(profile.domSelfCpuMs)}`,
    `domInEnvSetup=${formatMs(profile.domInEnvironmentSetupCpuMs)}`,
    // Jest only: the environment's lifecycle, which stands in for env time.
    ...(profile.environmentCpuMs > 0 ? [`envCpu=${formatMs(profile.environmentCpuMs)}`] : []),
    ...(profile.unreadableProfiles.length > 0
      ? [`unreadable=${profile.unreadableProfiles.length}`]
      : [])
  ].join(" ");
}

export function mergeCounters(
  target: Record<string, number>,
  source: Record<string, number> = {}
): void {
  for (const [key, value] of Object.entries(source)) {
    target[key] = (target[key] ?? 0) + value;
  }
}

// Highest count first, then by name.
function byCount(left: [string, number], right: [string, number]): number {
  return right[1] - left[1] || left[0].localeCompare(right[0]);
}

export function sortedCounters(counters: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counters).sort(byCount));
}

export function summarizeSuites(results: RunResult[]): Record<string, SuiteSummary> {
  const summaries: Record<string, SuiteSummary> = {};
  for (const [suite, suiteResults] of groupResults(results)) {
    summaries[suite] = suiteResults.some(runFailed) ? { failing: true } : {};
    for (const metric of summaryMetrics) {
      const values = suiteResults
        .map((result) => result[metric])
        .filter((value): value is number => typeof value === "number");
      if (values.length > 0) {
        summaries[suite][metric] = summarize(values);
      }
    }
  }
  return summaries;
}

function groupResults<T extends { suite: string; dom: DomEnvironment }>(
  results: T[]
): Map<string, T[]> {
  const bySuite = new Map<string, T[]>();
  for (const result of results) {
    const key = suiteLabel(result);
    const suiteResults = bySuite.get(key) ?? [];
    suiteResults.push(result);
    bySuite.set(key, suiteResults);
  }
  return bySuite;
}

export function summarize(values: number[]): Summary {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1]
  };
}

export function percentile(sorted: number[], percentileValue: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * percentileValue) - 1);
  return sorted[Math.max(0, index)];
}

export function printSummary(results: RunResult[]): void {
  const summaries = summarizeSuites(results);
  const rows = Object.entries(summaries).map(([label, summary]) => {
    const [suite, dom] = splitSuiteLabel(label);
    return [
      suite,
      dom,
      String(summary.wallMs?.count ?? 0),
      formatMs(summary.wallMs?.median),
      formatMs(summary.wallMs?.p95),
      formatMB(summary.peakPssMB?.max),
      formatMB(summary.peakProcessPssMB?.max),
      formatMs(summary.environmentMs?.median),
      formatMs(summary.transformMs?.median),
      formatMs(summary.setupMs?.median),
      formatMs(summary.importMs?.median),
      formatMs(summary.testsMs?.median),
      formatCount(summary.nativeDomSetupCount?.median),
      formatMs(summary.nativeDomSetupMs?.median),
      formatMs(summary.nativeDomPopulateGlobalMs?.median),
      formatMs(summary.nativeDomCreateWindowMs?.median),
      formatMs(summary.nativeDomHostCompatMs?.median),
      formatCount(summary.runtimeProfileCount?.median),
      formatCount(summary.runtimeWrappersCreated?.median)
    ];
  });

  printTable(
    [
      "suite",
      "dom",
      "runs",
      "wall med",
      "wall p95",
      "peak PSS",
      "peak proc PSS",
      "env med",
      "transform med",
      "setup med",
      "import med",
      "tests med",
      "nd setups",
      "nd setup med",
      "nd populate med",
      "nd window med",
      "nd host med",
      "rt profiles",
      "rt wrappers"
    ],
    rows
  );
}

export function printRuntimeHotPaths(results: RunResult[]): void {
  const rows: string[][] = [];
  for (const [label, group] of groupResults(results)) {
    const [suite, dom] = splitSuiteLabel(label);
    for (const [kind, field] of [
      ["native", "runtimeNativeCalls"],
      ["operation", "runtimeOperations"],
      ["wrapper", "runtimeWrapperKinds"]
    ] as const) {
      const counters: Record<string, number> = {};
      for (const result of group) {
        mergeCounters(counters, result[field]);
      }
      if (Object.keys(counters).length > 0) {
        rows.push([suite, dom, kind, formatTopCounters(counters)]);
      }
    }
  }

  if (rows.length > 0) {
    printTable(["suite", "dom", "kind", "top counters"], rows);
  }
}

export function printComparison(results: RunResult[]): void {
  const bySuiteAndDom = new Map<string, Map<DomEnvironment, { wall: Summary; failing: boolean }>>();
  for (const [label, summary] of Object.entries(summarizeSuites(results))) {
    const [suite, dom] = splitSuiteLabel(label);
    const wall = summary.wallMs;
    if (!wall) {
      continue;
    }
    const byDom =
      bySuiteAndDom.get(suite) ?? new Map<DomEnvironment, { wall: Summary; failing: boolean }>();
    byDom.set(dom as DomEnvironment, { wall, failing: Boolean(summary.failing) });
    bySuiteAndDom.set(suite, byDom);
  }

  const withTurboDom = options.domEnvironments.includes("turbo-dom");
  const rows: string[][] = [];
  for (const [suite, byDom] of bySuiteAndDom) {
    const native = byDom.get("native-dom");
    if (!native || byDom.size < 2) {
      continue;
    }
    // A failing DOM's wall time is printed, but it is not a result: no ratio.
    const cells = (dom: DomEnvironment) => {
      const entry = byDom.get(dom);
      if (!entry) {
        return ["-", "-"];
      }
      const wall = `${formatSpread(entry.wall)}${entry.failing ? " failing" : ""}`;
      if (dom === "native-dom") {
        return [wall, ""];
      }
      return [
        wall,
        entry.failing || native.failing
          ? "failing"
          : `${(entry.wall.median / native.wall.median).toFixed(2)}x`
      ];
    };
    const [nativeWall] = cells("native-dom");
    const [happyWall, happyRatio] = cells("happy-dom");
    const [jsdomWall, jsdomRatio] = cells("jsdom");
    const row = [suite, nativeWall, happyWall, jsdomWall, happyRatio, jsdomRatio];
    rows.push(withTurboDom ? [...row, ...cells("turbo-dom")] : row);
  }

  if (rows.length > 0) {
    printTable(
      [
        "suite",
        "native wall (min-max)",
        "happy wall (min-max)",
        "jsdom wall (min-max)",
        "happy/native",
        "jsdom/native",
        ...(withTurboDom ? ["turbo wall (min-max)", "turbo/native"] : [])
      ],
      rows
    );
  }
}

function formatSpread(summary: Summary): string {
  return `${formatMs(summary.median)} (${formatMs(summary.min)}-${formatMs(summary.max)})`;
}

function suiteLabel(result: { suite: string; dom: DomEnvironment }): string {
  return `${result.suite}\0${result.dom}`;
}

function splitSuiteLabel(label: string): [string, DomEnvironment] {
  const [suite, dom] = label.split("\0");
  return [suite, dom as DomEnvironment];
}

export function printSuiteCatalog(): void {
  printTable(
    ["suite", "ecosystem", "tier", "doms", "cwd", "description"],
    suites.map((suite) => [
      suite.name,
      suite.ecosystem,
      suite.tier,
      (Object.keys(suite.commands) as DomEnvironment[]).join(","),
      suite.cwd.replace(defaultRoot, "$NATIVE_DOM_REALWORLD_ROOT"),
      suite.description
    ])
  );
}

export function printTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index].length))
  );
  const line = (cells: string[]) =>
    cells.map((cell, index) => cell.padEnd(widths[index])).join("  ");
  console.log(`\n${line(headers)}`);
  console.log(line(widths.map((width) => "-".repeat(width))));
  for (const row of rows) {
    console.log(line(row));
  }
}

export function formatRun(label: string, result: RunResult): string {
  return [
    `${label}:`,
    `exit=${result.exitCode ?? "signal"}`,
    `passed=${result.tests ? `${result.tests.passed}/${result.tests.total}` : "-"}`,
    // The unexpected failures; the runner's failed count includes accepted ones.
    ...(result.failedTests.length > 0 ? [`failed=${result.failedTests.length}`] : []),
    ...(result.acceptedFailures.length > 0 ? [`accepted=${result.acceptedFailures.length}`] : []),
    `wall=${formatMs(result.wallMs)}`,
    `peakPss=${formatMB(result.peakPssMB)}`,
    `peakProcPss=${formatMB(result.peakProcessPssMB)}`,
    ...(result.anonHugePagesAtPeakPssMB === undefined
      ? []
      : [`anonHugeAtPeak=${formatMB(result.anonHugePagesAtPeakPssMB)}`]),
    `duration=${formatMs(result.durationMs)}`,
    `env=${formatMs(result.environmentMs)}`,
    `transform=${formatMs(result.transformMs)}`,
    `setup=${formatMs(result.setupMs)}`,
    `import=${formatMs(result.importMs)}`,
    `tests=${formatMs(result.testsMs)}`,
    `ndSetups=${formatCount(result.nativeDomSetupCount)}`,
    `ndSetup=${formatMs(result.nativeDomSetupMs)}`,
    `ndPopulate=${formatMs(result.nativeDomPopulateGlobalMs)}`,
    `rtProfiles=${formatCount(result.runtimeProfileCount)}`,
    `rtWrappers=${formatCount(result.runtimeWrappersCreated)}`
  ].join(" ");
}

function formatTopCounters(counters: Record<string, number>, limit = 8): string {
  return Object.entries(counters)
    .sort(byCount)
    .slice(0, limit)
    .map(([name, count]) => `${name}=${count}`)
    .join(", ");
}

function formatCount(value: number | undefined): string {
  return value === undefined ? "-" : String(Math.round(value));
}

export function formatMB(value: number | undefined): string {
  return value === undefined ? "-" : `${Math.round(value)}MB`;
}

export function formatMs(value: number | undefined): string {
  if (value === undefined) {
    return "-";
  }
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${value.toFixed(0)}ms`;
}
