// Combines the JSON reports of one suite's --shard runs into the report of a whole run:
// test counts and wall times summed, failing tests listed together, peak memory the
// largest shard's. Reads bench:real and bench:browser reports alike.
//
//   bench:real:merge -- shard-1.json shard-2.json ... --json=merged.json
//
// Wall times of a merged run are the shards' sum, not a run's time: the shards ran in
// parallel jobs, each with its own runner startup. Use them as data, not against budgets.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { allowanceOf } from "./benchmark-failures.js";
import type { TestCounts, parseWorkload } from "./realworld-output.js";

type Workload = NonNullable<ReturnType<typeof parseWorkload>>;

type Run = Record<string, unknown> & {
  exitCode?: number | null;
  wallMs?: number;
  pssSamples?: number;
  shard?: string;
  tests?: TestCounts;
  timeouts?: number;
  failureAllowance?: number;
  realmLeakWarnings?: number;
  realmLeakCapped?: boolean;
  workload?: Workload;
};

interface Report {
  shard?: { index: number; count: number };
  results?: Run[];
  runs?: Run[];
  checkouts?: Record<string, unknown>;
  threadEnv?: { RAYON_NUM_THREADS?: string; TOKIO_WORKER_THREADS?: string };
  pssIntervalMs?: number;
  [key: string]: unknown;
}

const summedCounts = ["passed", "failed", "skipped", "todo", "total"] as const;
const listed = ["failedTests", "acceptedFailures", "unhandledErrorOrigins"] as const;
const largest = ["peakPssMB", "peakProcessPssMB", "peakTreePssKB", "peakProcessPssKB"] as const;

/** The run's identity apart from its shard: suite, DOM and index, or project, mode and index. */
function runKey(run: Run): string {
  return JSON.stringify([run.suite ?? run.project, run.dom ?? run.mode, run.index]);
}

export function mergeReports(reports: Report[]): Report {
  if (reports.length === 0) {
    throw new Error("merge: no reports");
  }
  const first = reports[0]!;
  for (const report of reports) {
    if (
      report.threadEnv?.RAYON_NUM_THREADS !== first.threadEnv?.RAYON_NUM_THREADS ||
      report.threadEnv?.TOKIO_WORKER_THREADS !== first.threadEnv?.TOKIO_WORKER_THREADS
    ) {
      throw new Error("merge: shards have different native thread settings");
    }
    if (report.pssIntervalMs !== first.pssIntervalMs) {
      throw new Error("merge: shards have different memory sampling settings");
    }
  }
  const counts = new Set(reports.map((report) => report.shard?.count));
  if (counts.size !== 1 || counts.has(undefined)) {
    throw new Error("merge: every report needs --shard with the same shard count");
  }
  const count = reports[0]!.shard!.count;
  const indexes = reports.map((report) => report.shard!.index).sort((a, b) => a - b);
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter(
    (index) => !indexes.includes(index)
  );
  if (missing.length > 0 || indexes.length !== count) {
    throw new Error(
      `merge: expected shards 1..${count} once each, got ${indexes.join(", ")}${missing.length ? `; missing ${missing.join(", ")}` : ""}`
    );
  }
  const field = first.results ? "results" : "runs";
  const other = field === "results" ? "runs" : "results";
  if (reports.some((report) => !Array.isArray(report[field]) || report[other] !== undefined)) {
    throw new Error(
      "merge: all shards must come from the same harness (bench:real or bench:browser)"
    );
  }
  const merged = new Map<string, Run>();
  // In shard order, so the combined test-identity digest doesn't depend on the argument order.
  const ordered = [...reports].sort((a, b) => a.shard!.index - b.shard!.index);
  for (const report of ordered) {
    for (const run of report[field]!) {
      const key = runKey(run);
      const previous = merged.get(key);
      merged.set(key, previous ? mergeRun(previous, run) : { ...run });
    }
  }
  const { shard: _shard, summaries: _summaries, ...rest } = reports[0]!;
  return {
    ...rest,
    // Each shard records the checkouts it ran; they are the same pins.
    checkouts: Object.assign({}, ...reports.map((report) => report.checkouts ?? {})),
    shards: { count, merged: indexes },
    [field]: [...merged.values()].map(({ shard: _runShard, ...run }) => run)
  };
}

function mergeRun(a: Run, b: Run): Run {
  const run: Run = { ...a };
  run.exitCode = a.exitCode === 0 ? b.exitCode : a.exitCode;
  run.wallMs = (a.wallMs ?? 0) + (b.wallMs ?? 0);
  if (a.pssSamples !== undefined || b.pssSamples !== undefined) {
    run.pssSamples = (a.pssSamples ?? 0) + (b.pssSamples ?? 0);
  }
  if (a.tests || b.tests) {
    const tests = { passed: 0, failed: 0, skipped: 0, todo: 0, total: 0 };
    for (const key of summedCounts) {
      tests[key] = (a.tests?.[key] ?? 0) + (b.tests?.[key] ?? 0);
    }
    // A shard that printed no summary leaves the sum incomplete: drop it rather than
    // report a pass count that looks whole.
    run.tests = a.tests && b.tests ? tests : undefined;
  }
  for (const key of listed) {
    const values = [a[key], b[key]].filter(Array.isArray).flat();
    if (values.length > 0 || key in a || key in b) run[key] = values;
  }
  // Huge pages describe the tree peak, even if a different shard used more of them.
  for (const [peak, huge] of [
    ["peakPssMB", "anonHugePagesAtPeakPssMB"],
    ["peakTreePssKB", "anonHugePagesAtPeakPssKB"]
  ] as const) {
    const left = a[peak];
    const right = b[peak];
    if (typeof right === "number" && (typeof left !== "number" || right > left)) {
      if (b[huge] === undefined) delete run[huge];
      else run[huge] = b[huge];
    }
  }
  for (const key of largest) {
    const values = [a[key], b[key]].filter((value): value is number => typeof value === "number");
    if (values.length > 0) run[key] = Math.max(...values);
  }
  if (a.timeouts || b.timeouts) run.timeouts = (a.timeouts ?? 0) + (b.timeouts ?? 0);
  // Each part's job judged its own run against its own allowance (benchmark-failures.ts), so
  // the merged run is judged against their sum, not against an allowance of the summed tests.
  run.failureAllowance = allowanceOf(a) + allowanceOf(b);
  if (a.realmLeakWarnings || b.realmLeakWarnings) {
    run.realmLeakWarnings = (a.realmLeakWarnings ?? 0) + (b.realmLeakWarnings ?? 0);
    run.realmLeakCapped = Boolean(a.realmLeakCapped || b.realmLeakCapped);
  }
  // Which tests ran: the parts' digests chained in shard order, their counts summed and their
  // pools together. A part without one leaves the whole unverified.
  if (a.workload || b.workload) {
    run.workload = a.workload && b.workload ? mergeWorkload(a.workload, b.workload) : undefined;
    if (!run.workload) delete run.workload;
  }
  for (const key of ["unhandledErrors"] as const) {
    if (key in a || key in b) run[key] = Boolean(a[key]) || Boolean(b[key]);
  }
  run.environmentError = a.environmentError ?? b.environmentError;
  if (run.environmentError === undefined) delete run.environmentError;
  return run;
}

function mergeWorkload(a: Workload, b: Workload): Workload {
  const union = <T>(left: T[] | undefined, right: T[] | undefined) =>
    left === undefined && right === undefined
      ? undefined
      : [...new Set([...(left ?? []), ...(right ?? [])])].sort();
  const domPools = union(a.domPools, b.domPools);
  const domIsolate = union(a.domIsolate, b.domIsolate);
  return {
    digest: createHash("sha256").update(`${a.digest}\n${b.digest}`).digest("hex"),
    count: a.count + b.count,
    pools: union(a.pools, b.pools)!,
    ...(domPools ? { domPools } : {}),
    ...(domIsolate ? { domIsolate } : {}),
    // Parts run disjoint files, so their fingerprints combine.
    ...(a.files && b.files ? { files: { ...a.files, ...b.files } } : {})
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files: string[] = [];
  let json: string | undefined;
  for (const arg of process.argv.slice(2)) {
    if (arg === "--") continue;
    if (arg.startsWith("--json=")) json = arg.slice("--json=".length);
    else if (arg.startsWith("--")) throw new Error(`merge: unknown option ${arg}`);
    else files.push(arg);
  }
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const report = mergeReports(
    files.map((file) => JSON.parse(readFileSync(resolve(cwd, file), "utf8")) as Report)
  );
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (json) {
    writeFileSync(resolve(cwd, json), text);
    console.log(`merged ${files.length} shards into ${resolve(cwd, json)}`);
  } else {
    process.stdout.write(text);
  }
}
