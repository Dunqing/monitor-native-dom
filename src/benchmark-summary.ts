import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allowanceOf, failuresOf, isFileFailure, runOutcome } from "./benchmark-failures.js";
import type { BrowserRun } from "./browser-mode.js";
import type { BenchmarkPlan } from "./benchmark.js";
import type { NativeBinding } from "./realworld-install-check.js";
import type { OwnCostRun } from "./realworld-report.js";
import type { Exclusions, RunResult } from "./realworld-runner.js";

interface Report {
  nativeBinding?: NativeBinding;
  checkouts?: Record<string, { commit?: string }>;
  exclusions?: Record<string, Partial<Exclusions>>;
  results?: RunResult[];
  runs?: BrowserRun[];
  ownCost?: { runs: OwnCostRun[] };
}

export interface Measure {
  wallMs?: number;
  wallRangeMs?: [number, number];
  peakPssMB?: number;
  ownCostMs?: number;
  invalidProfile?: boolean;
  passed?: number;
  failedRuns: number;
  rounds: number;
  timedSamples?: { wall: number[]; memory?: number[] };
  workload?: string;
  pools?: string;
  /** Whether DOM test files ran isolated ("true", "false" or both), when the run recorded it. */
  isolate?: string;
  /** The DOM library's version (Chromium's for chromium), when the run recorded it. */
  domVersion?: string;
  checkout?: string;
  build?: string;
  issues: string[];
  /** Each test file's fingerprint in the first sample, to name the files two sides differ in. */
  files?: Record<string, string>;
  /** Files whose tests changed between this side's samples. */
  changedFiles?: string[];
  /**
   * Failures in runs that still counted (benchmark-failures.ts), by name, with how many of the
   * side's runs, warmup included, had each. Listed to look into later, not held against it.
   */
  failures?: { test: string; runs: number }[];
  /** How many runs the side had, warmup included: what `failures`' counts are out of. */
  runs?: number;
}

/** The files whose fingerprints are not the same in every map, a file missing from some included. */
export function differingFiles(maps: Record<string, string>[]): string[] {
  const names = new Set(maps.flatMap((map) => Object.keys(map)));
  return [...names].filter((name) => new Set(maps.map((map) => map[name])).size > 1).sort();
}

export interface EntrySummary {
  kind: "suite" | "browser";
  name: string;
  sides: Record<string, Record<string, Measure>>;
  plan?: BenchmarkPlan;
  binding?: { commit?: string };
  /** What every side left out (from native-dom's main side). */
  excluded?: Excluded;
  invalidArtifacts?: string[];
}

export interface Excluded {
  excludedFiles: number;
  /** Known failures skipped by name on every side because native-dom fails them. */
  nativeDom: number;
  /** Known failures skipped by name on every side because a reference fails them. */
  byDom: Record<string, number>;
  skipList: number;
  runInPlace: number;
}

const count = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;

// Numbers only: the feed is public, and reasons or test names stay in the repository.
export function excludedCounts(value: Partial<Exclusions> | undefined): Excluded | undefined {
  if (!value || typeof value !== "object") return;
  const byDom: Record<string, number> = {};
  for (const [dom, n] of Object.entries(value.byDom ?? {}))
    if (/^[a-z,-]+$/.test(dom) && count(n)) byDom[dom] = count(n);
  return {
    excludedFiles: count(value.excludedFiles),
    nativeDom: count(value.nativeDom),
    byDom,
    skipList: count(value.skipList),
    runInPlace: count(value.runInPlace)
  };
}

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

interface Sample {
  round: number;
  run: RunResult | BrowserRun;
  report: Report;
  profileReport?: Report;
}

function buildId(binding?: NativeBinding) {
  if (
    !binding?.commit ||
    !binding.profile ||
    !Array.isArray(binding.features) ||
    !Number.isSafeInteger(binding.bytes) ||
    binding.bytes <= 0
  )
    return undefined;
  return [
    binding.commit,
    binding.profile,
    binding.features.join(","),
    binding.bytes,
    binding.dirty
  ].join(":");
}

function sameWorkload(timed: RunResult["workload"], profiled: OwnCostRun["workload"]) {
  return (
    timed?.digest === profiled?.digest &&
    timed?.count === profiled?.count &&
    timed?.pools.join(",") === profiled?.pools.join(",") &&
    timed?.domPools?.join(",") === profiled?.domPools?.join(",")
  );
}

function profileCost(timed: Sample[], name: string, side: string, plan?: BenchmarkPlan) {
  const expected = plan?.sides.find((item) => item.side === side)?.ownCostRuns;
  if (expected === 0 || !timed.length) return {};
  const setup: number[] = [];
  const cpu: number[] = [];
  const invalid = { invalidProfile: true };
  for (const { run, report, profileReport } of timed) {
    if (!("dom" in run)) return {};
    const source = plan?.separateProfiles ? profileReport : report;
    const profiles = source?.ownCost?.runs?.filter((profile) => profile.dom === run.dom) ?? [];
    if (expected === undefined && !profiles.length) return {};
    if (expected !== undefined && profiles.length !== expected) return invalid;
    if (
      plan?.separateProfiles &&
      (!source ||
        !source.checkouts?.[name]?.commit ||
        source.checkouts[name].commit !== report.checkouts?.[name]?.commit ||
        !buildId(source.nativeBinding) ||
        buildId(source.nativeBinding) !== buildId(report.nativeBinding))
    )
      return invalid;
    if (plan?.runner !== "jest") {
      if (run.environmentMs == null || !Number.isFinite(run.environmentMs) || run.environmentMs < 0)
        return invalid;
      setup.push(run.environmentMs);
    }
    for (const profile of profiles) {
      if (
        profile.failed ||
        profile.timeouts ||
        (profile.failedTests ?? []).some(isFileFailure) ||
        (profile.failureCount ?? profile.failedTests?.length ?? 0) > allowanceOf(run) ||
        profile.missingWorkerProfiles ||
        profile.unreadableWorkerProfiles ||
        !Number.isFinite(profile.domCpuMs) ||
        profile.domCpuMs < 0 ||
        !sameWorkload(run.workload, profile.workload)
      )
        return invalid;
      if (plan?.runner === "jest") {
        if (!Number.isFinite(profile.environmentCpuMs) || profile.environmentCpuMs < 0)
          return invalid;
        setup.push(profile.environmentCpuMs);
      }
      cpu.push(profile.domCpuMs);
    }
  }
  return { ownCostMs: median(setup)! + median(cpu)! };
}

function measure(samples: Sample[], side: string, { name, plan }: EntrySummary): Measure {
  const timed = samples.filter((sample) => sample.round > 0).sort((a, b) => a.round - b.round);
  const issues = new Set<string>();
  const participant = plan?.sides.find((item) => item.side === side);
  if (!plan || !participant) issues.add("no plan");
  else {
    const first = plan.warmup ? 0 : 1;
    const rounds = samples.map((sample) => sample.round).sort((left, right) => left - right);
    if (
      rounds.length !== plan.rounds + 1 - first ||
      rounds.some((round, index) => round !== index + first)
    ) {
      issues.add("incomplete rounds");
    }
  }
  const workloads = new Set<string>();
  const pools = new Set<string>();
  const builds = new Set<string>();
  const checkouts = new Set<string>();
  const versions = new Set<string>();
  const isolation = new Set<string>();
  let failedRuns = 0;
  const failures = new Map<string, number>();
  const fileMaps: Record<string, string>[] = [];
  for (const { round, run, report } of samples) {
    const { tests, workload } = run;
    if (round && workload?.files) fileMaps.push(workload.files);
    if (participant && participant.dom !== ("dom" in run ? run.dom : run.mode)) {
      issues.add("unexpected environment");
    }
    // Accepted known failures, listed for this DOM and run in place, don't fail a run, and a
    // few failures within the allowance leave it counting, recorded by name; the workload
    // check below still requires both sides to have run the same tests.
    const outcome = runOutcome(run);
    if (outcome === "failed") {
      issues.add(round ? "failed tests/run" : "warmup failed");
      if (round) failedRuns++;
    } else if (outcome === "tolerated") {
      for (const test of new Set(failuresOf(run)))
        failures.set(test, (failures.get(test) ?? 0) + 1);
    }
    if (!Number.isFinite(run.wallMs) || run.wallMs <= 0) issues.add("invalid time");
    if (!tests?.passed || !tests.total) issues.add("missing counts");
    if (
      plan?.runner === "vitest" &&
      (!workload?.digest || !workload.pools?.length || workload.count !== tests?.total)
    )
      issues.add("unverified tests");
    // Which tests ran, not how they ended: an accepted failure is still a test that ran. Only
    // timed rounds: a warmup that lost a test file to a crashed page changes no measurement.
    if (round && tests)
      workloads.add(
        [
          tests.passed + tests.failed,
          tests.skipped,
          tests.todo,
          tests.total,
          workload?.digest
        ].join(":")
      );
    const actual = workload?.pools?.join(",");
    if (actual) pools.add(actual);
    if (
      (side === "realm" || side === "realm-aa") &&
      (workload?.domPools ?? workload?.pools)?.join(",") !== "native-dom-vm-forks"
    ) {
      issues.add("pool mismatch");
    }
    if ("mode" in run && (side === "main" || side === "aa") && actual !== "threads")
      issues.add("pool mismatch");
    // The matched baseline for realmPool runs with isolation off.
    const isolate = workload?.domIsolate?.join(",");
    if (isolate) isolation.add(isolate);
    if (side.startsWith("noisolate-") && isolate !== "false") issues.add("isolation mismatch");
    if (typeof run.domVersion === "string") versions.add(run.domVersion);
    const build = buildId(report.nativeBinding);
    if (build) builds.add(build);
    else if (side !== "chromium") issues.add("missing build");
    const checkout = report.checkouts?.[name]?.commit;
    if (checkout) checkouts.add(checkout);
    else issues.add("missing checkout");
  }
  const [pool] = pools;
  if (workloads.size > 1) issues.add("tests changed");
  if (builds.size > 1 || checkouts.size > 1) issues.add("revision changed");
  if (versions.size > 1) issues.add("DOM version changed");
  if (pools.size > 1 || (side.startsWith("vm-") && pool !== "vmForks")) issues.add("pool mismatch");
  const wall = timed.map(({ run }) => run.wallMs);
  const pss = timed.flatMap(({ run }) => run.peakPssMB ?? []);
  return {
    wallMs: median(wall),
    wallRangeMs: wall.length > 1 ? [Math.min(...wall), Math.max(...wall)] : undefined,
    peakPssMB: pss.length === timed.length ? median(pss) : undefined,
    ...profileCost(timed, name, side, plan),
    passed: median(timed.flatMap(({ run }) => run.tests?.passed ?? [])),
    failedRuns,
    rounds: timed.length,
    timedSamples: { wall, memory: pss.length === wall.length ? pss : undefined },
    issues: [...issues],
    pools: pool,
    ...(versions.size === 1 ? { domVersion: [...versions][0] } : {}),
    ...(isolation.size ? { isolate: [...isolation].join(";") } : {}),
    workload: [...workloads][0],
    checkout: [...checkouts][0],
    build: [...builds][0],
    ...(fileMaps.length ? { files: fileMaps[0] } : {}),
    ...(workloads.size > 1 && fileMaps.length > 1
      ? { changedFiles: differingFiles(fileMaps) }
      : {}),
    ...(failures.size
      ? {
          failures: [...failures]
            .map(([test, runs]) => ({ test, runs }))
            .sort((a, b) => b.runs - a.runs || a.test.localeCompare(b.test)),
          runs: samples.length
        }
      : {})
  };
}

const fileName =
  /^(suite|browser)-(.+?)-(?:plan|(main|aa|chromium|realm|realm-aa|happy-dom|jsdom|noisolate-native-dom|noisolate-happy-dom|noisolate-jsdom|vm-native-dom|vm-happy-dom|vm-jsdom)-(\d+))\.json$/;

function validPlan(plan: BenchmarkPlan) {
  return (
    (plan.runner === "vitest" || plan.runner === "jest") &&
    Number.isSafeInteger(plan.rounds) &&
    plan.rounds > 0 &&
    typeof plan.warmup === "boolean" &&
    Array.isArray(plan.sides) &&
    plan.sides.length > 0 &&
    plan.sides.every(
      (item) =>
        typeof item?.side === "string" &&
        typeof item.dom === "string" &&
        Number.isSafeInteger(item.ownCostRuns) &&
        item.ownCostRuns >= 0
    )
  );
}

function validRun(run: RunResult | BrowserRun | OwnCostRun) {
  if (!run || typeof run !== "object" || typeof ("dom" in run ? run.dom : run.mode) !== "string")
    return false;
  const { workload } = run;
  if (!workload) return true;
  const { pools, domPools, domIsolate } = workload;
  return (
    (domIsolate === undefined ||
      (Array.isArray(domIsolate) && domIsolate.every((value) => typeof value === "boolean"))) &&
    Array.isArray(pools) &&
    pools.every((pool) => typeof pool === "string") &&
    (domPools === undefined ||
      (Array.isArray(domPools) && domPools.every((pool) => pools.includes(pool))))
  );
}

function validReport(report: Report) {
  const runs = report.results ?? report.runs;
  return (
    Array.isArray(runs) &&
    runs.every(validRun) &&
    (!report.ownCost || (Array.isArray(report.ownCost.runs) && report.ownCost.runs.every(validRun)))
  );
}

function readArtifact<T>(
  dir: string,
  file: string,
  summary: EntrySummary,
  valid: (data: T) => boolean
): T | undefined {
  try {
    const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (data && valid(data)) return data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  (summary.invalidArtifacts ??= []).push(file);
  return undefined;
}

export function summarize(dir: string): EntrySummary[] {
  const entries = new Map<string, { summary: EntrySummary; samples: Map<string, Sample[]> }>();
  const files = new Set(readdirSync(dir).sort());
  for (const file of files) {
    const match = fileName.exec(file);
    if (!match) continue;
    const [, kind, name, side, round] = match;
    const key = `${kind}-${name}`;
    const entry = entries.get(key) ?? {
      summary: { kind: kind as EntrySummary["kind"], name, sides: {} } as EntrySummary,
      samples: new Map<string, Sample[]>()
    };
    entries.set(key, entry);
    if (!side) {
      const plan = readArtifact(dir, file, entry.summary, validPlan);
      if (!plan) continue;
      entry.summary.plan = plan;
      for (const item of plan.sides) {
        const id = `${item.side}/${item.dom}`;
        if (!entry.samples.has(id)) entry.samples.set(id, []);
      }
      continue;
    }
    const data = readArtifact(dir, file, entry.summary, validReport);
    if (!data) continue;
    const profileFile = file.replace(/\.json$/, "-profile.json");
    const profileReport = files.has(profileFile)
      ? readArtifact(dir, profileFile, entry.summary, validReport)
      : undefined;
    if (data.nativeBinding && side === "main")
      entry.summary.binding = { commit: data.nativeBinding.commit };
    if (side === "main" && data.exclusions?.[name])
      entry.summary.excluded ??= excludedCounts(data.exclusions[name]);
    for (const run of data.results ?? data.runs ?? []) {
      const dom = "dom" in run ? run.dom : run.mode;
      const id = `${side}/${dom}`;
      const samples = entry.samples.get(id) ?? [];
      samples.push({ round: Number(round), run, report: data, profileReport });
      entry.samples.set(id, samples);
    }
  }
  return [...entries.values()].map(({ summary, samples }) => {
    for (const [id, runs] of samples) {
      const [side, dom] = id.split("/");
      const group = side.startsWith("vm-")
        ? "vm"
        : side.startsWith("noisolate-")
          ? "noisolate"
          : ["happy-dom", "jsdom"].includes(side)
            ? "main"
            : side;
      (summary.sides[group] ??= {})[dom] = measure(runs, side, summary);
    }
    return summary;
  });
}

/** Which side a summary group and DOM stand for, in words. */
export function sideLabel(group: string, dom: string) {
  if (dom === "chromium") return "Chromium";
  if (group === "main" || group === "chromium")
    return dom === "native-dom" ? "native-dom, project pool" : dom;
  if (group === "aa") return "native-dom, project pool A/A";
  if (group === "realm") return "native-dom, realmPool";
  if (group === "realm-aa") return "native-dom, realmPool A/A";
  if (group === "noisolate") return `${dom}, isolation off`;
  if (group === "vm") return `${dom}, vmForks`;
  return `${dom} (${group})`;
}

/** An entry's recorded failures, side by side, each with how many of the side's runs had it. */
export function recordedFailures(entry: EntrySummary) {
  return Object.entries(entry.sides).flatMap(([group, doms]) =>
    Object.entries(doms).flatMap(([dom, measure]) =>
      (measure.failures ?? []).map(({ test, runs }) => ({
        side: sideLabel(group, dom),
        test,
        runs,
        of: measure.runs ?? runs
      }))
    )
  );
}

function issues(native: Measure | undefined, other: Measure | undefined, samePool: boolean) {
  if (!native || !other) return ["missing side"];
  const reasons = new Set([...native.issues, ...other.issues]);
  if (native.workload !== other.workload) reasons.add("different tests");
  if (native.checkout !== other.checkout || (other.build && other.build !== native.build))
    reasons.add("different revisions");
  if (samePool && native.pools !== other.pools) reasons.add("different pools");
  return [...reasons];
}

// The project pool, the DOM comparison, comes first; then realmPool, native-dom's own pool,
// end-to-end against the project pool; then the opt-in isolation-off diagnostic.
export const comparisonGroups = [
  ["main", "Project pool (every DOM on the project's pool)"],
  ["realm", "realmPool vs project pool (end-to-end, not a DOM comparison)"],
  ["realm-matched", "realmPool vs isolation off (diagnostic)"],
  ["noisolate", "Isolation off (every DOM on the project's pool, diagnostic)"],
  ["vm", "Matched vmForks"],
  ["browser", "Browser mode vs Chromium"]
] as const;

/**
 * What the reference side ran on, so readers can tell a DOM comparison from an end-to-end one.
 * endToEnd rows compare native-dom's realmPool (isolation off, workers reused) with a reference
 * that keeps isolation on, so they include the pool's own speedup.
 */
export function baselineFor(group: ComparisonGroup, variant: string) {
  if (group === "realm-matched" || group === "noisolate")
    return { baseline: "isolation off", endToEnd: false };
  if (group === "vm") return { baseline: "vmForks", endToEnd: false };
  if (group === "browser") return { baseline: "Chromium", endToEnd: variant === "realm" };
  if (group === "realm") return { baseline: "project pool", endToEnd: true };
  return { baseline: "project pool", endToEnd: false };
}

type ComparisonGroup = (typeof comparisonGroups)[number][0];

/** The largest |log(control / main)| over the timed rounds, or undefined with fewer than two. */
export function controlNoise(main?: number[], control?: number[]) {
  const positive = (value: number) => Number.isFinite(value) && value > 0;
  if (
    !main ||
    !control ||
    main.length < 2 ||
    main.length !== control.length ||
    !main.every(positive) ||
    !control.every(positive)
  )
    return;
  return Math.max(...main.map((value, i) => Math.abs(Math.log(control[i] / value))));
}

/**
 * The same job's A/A noise: how far two installs of the same build drift apart, as the largest
 * |log ratio| of a round. The project pool and realmPool each have their own control; a pool's
 * noise applies to every row of the entry that runs native-dom on it.
 */
export function entryNoise(
  entry: EntrySummary,
  pool: "main" | "realm" = "main"
): { wallMs?: number; peakPssMB?: number } {
  const main = entry.sides[pool]?.["native-dom"];
  const aa = entry.sides[pool === "realm" ? "realm-aa" : "aa"]?.["native-dom"];
  if (!main || !aa || issues(main, aa, true).length) return {};
  return {
    wallMs: controlNoise(main.timedSamples?.wall, aa.timedSamples?.wall),
    peakPssMB: controlNoise(main.timedSamples?.memory, aa.timedSamples?.memory)
  };
}

/**
 * Whether a valid ratio falls inside the A/A noise, so it reads as a tie rather than a win or a
 * loss. Undefined when there is no ratio or no noise estimate.
 */
export function withinNoise(
  native: Measure | undefined,
  other: Measure | undefined,
  noise: number | undefined,
  metric: "wallMs" | "peakPssMB"
) {
  const ratio = (other?.[metric] ?? NaN) / (native?.[metric] ?? NaN);
  if (!Number.isFinite(ratio) || ratio <= 0 || noise === undefined) return undefined;
  return Math.abs(Math.log(ratio)) <= noise;
}

export function* comparisons(entries: EntrySummary[], group: ComparisonGroup, commit?: string) {
  for (const entry of entries) {
    const browser = entry.kind === "browser";
    if (browser !== (group === "browser")) continue;
    const { sides, plan } = entry;
    const refs = browser
      ? sides.chromium
      : group === "vm"
        ? sides.vm
        : group === "realm-matched" || group === "noisolate"
          ? sides.noisolate
          : sides.main;
    for (const variant of browser ? ["main", "realm"] : [group]) {
      const native = sides[variant === "realm-matched" ? "realm" : variant]?.["native-dom"];
      if (!native && variant !== "main") continue;
      const aa =
        variant === "main"
          ? sides.aa?.["native-dom"]
          : variant.startsWith("realm")
            ? sides["realm-aa"]?.["native-dom"]
            : undefined;
      const control = aa && !issues(native, aa, true).length ? aa : undefined;
      for (const ref of browser ? ["chromium"] : ["happy-dom", "jsdom"]) {
        const other = refs?.[ref];
        if (!other && !browser) continue;
        const reasons = issues(native, other, !browser && !variant.startsWith("realm"));
        // realmPool keeps isolation when a project sets it; then the matched rows don't match.
        if (group === "realm-matched" && native?.isolate !== other?.isolate)
          reasons.push("isolation mismatch");
        const expected = commit ?? entry.binding?.commit;
        if (expected && !native?.build?.startsWith(expected)) reasons.push("wrong build");
        const pool = variant.startsWith("realm")
          ? "realmPool"
          : (native?.pools ?? plan?.runner ?? "baseline");
        const invalidProfile = Boolean(native?.invalidProfile || other?.invalidProfile);
        // No A/A control runs with isolation off, so those ratios stay indicative.
        const noise =
          variant === "vm" || variant === "noisolate"
            ? {}
            : entryNoise(entry, variant.startsWith("realm") ? "realm" : "main");
        const valid = !reasons.length;
        yield {
          entry,
          pool,
          ref,
          native,
          other,
          control,
          reasons,
          invalidProfile,
          ...baselineFor(group, variant),
          noise,
          // Fewer than two rounds, or no A/A estimate: a ratio is a single reading.
          indicative:
            (native?.rounds ?? 0) < 2 || (other?.rounds ?? 0) < 2 || noise.wallMs === undefined,
          tie: {
            wallMs: valid ? withinNoise(native, other, noise.wallMs, "wallMs") : undefined,
            peakPssMB: valid ? withinNoise(native, other, noise.peakPssMB, "peakPssMB") : undefined
          }
        };
      }
    }
  }
}

const seconds = (ms?: number) => (ms === undefined ? "–" : `${(ms / 1000).toFixed(2)} s`);
const range = (value?: Measure) =>
  value?.wallRangeMs?.map((ms) => (ms / 1000).toFixed(2)).join("–") ?? "–";
const ratio = (other?: number, native?: number) =>
  !other || !native ? "–" : `${(other / native).toFixed(2)}x`;
const percent = (aa?: number, main?: number) =>
  !aa || !main ? "–" : `${(((aa - main) / main) * 100).toFixed(1)}%`;

export function markdown(entries: EntrySummary[], commit?: string): string {
  const project = entries.length === 1 ? `${entries[0].name} · ${entries[0].kind}` : "Benchmarks";
  const lines = [
    `## ${project}${commit ? ` at \`${commit.slice(0, 7)}\`` : ""}`,
    "",
    "Median wall time. **Speed = reference ÷ native-dom**. Above 1× favors native-dom. A dash means no valid comparison.",
    ""
  ];
  if (!entries.length) lines.push("No benchmark reports found.", "");
  for (const entry of entries) {
    for (const file of entry.invalidArtifacts ?? [])
      lines.push(`Ignored invalid artifact: \`${file}\`.`, "");
  }
  // Which test files lie behind "tests changed" and "different tests", once per pair of sides.
  const differences = new Set<string>();
  const fileList = (files: string[] | undefined) =>
    !files
      ? "no per-file fingerprints recorded"
      : files.length === 0
        ? "no file differs (the counts changed)"
        : `${files
            .slice(0, 10)
            .map((file) => `\`${file}\``)
            .join(", ")}${files.length > 10 ? ` and ${files.length - 10} more` : ""}`;
  for (const [group, title] of comparisonGroups) {
    const rows: string[] = [];
    const timing: string[] = [];
    const resources: string[] = [];
    for (const {
      entry,
      pool,
      ref,
      native,
      other,
      control,
      reasons,
      invalidProfile,
      endToEnd,
      indicative,
      tie
    } of comparisons(entries, group, commit)) {
      const speed = reasons.length ? "–" : ratio(other?.wallMs, native?.wallMs);
      const cost = reasons.length ? "–" : ratio(other?.ownCostMs, native?.ownCostMs);
      const notes = reasons.length
        ? reasons
        : [...(tie.wallMs ? ["within A/A noise"] : []), ...(indicative ? ["indicative"] : [])];
      const status =
        [...notes, ...(invalidProfile ? ["invalid CPU profile"] : [])].join(", ") || "OK";
      const label = endToEnd ? ", end-to-end" : group === "noisolate" ? ", isolation off" : "";
      const pair = `| ${entry.name} (${pool}${label}) | ${ref} |`;
      const { plan } = entry;
      const rounds = `${plan?.rounds ?? "?"}${plan?.warmup === false ? " no warmup" : ""}`;
      const aa = control
        ? `${percent(control.wallMs, native?.wallMs)}, ${percent(control.peakPssMB, native?.peakPssMB)}`
        : "–";
      rows.push(
        `${pair} ${seconds(native?.wallMs)} | ${seconds(other?.wallMs)} | ${speed} | ${status} |`
      );
      timing.push(
        `${pair} ${rounds} | ${native?.passed ?? "–"} / ${other?.passed ?? "–"} | ${range(native)} / ${range(other)} | ${native?.domVersion ?? "–"} / ${other?.domVersion ?? "–"} |`
      );
      resources.push(
        `${pair} ${seconds(native?.ownCostMs)} / ${seconds(other?.ownCostMs)} | ${cost} | ${native?.peakPssMB?.toFixed(0) ?? "–"} / ${other?.peakPssMB?.toFixed(0) ?? "–"} | ${aa} |`
      );
      const where = `${entry.name} (${pool}${label})`;
      for (const [dom, side] of [
        ["native-dom", native],
        [ref, other]
      ] as const) {
        if (side?.issues.includes("tests changed"))
          differences.add(
            `- ${where}, ${dom}: tests changed between rounds in ${fileList(side.changedFiles)}`
          );
      }
      if (reasons.includes("different tests"))
        differences.add(
          `- ${where}: native-dom and ${ref} ran different tests in ${fileList(
            native?.files && other?.files ? differingFiles([native.files, other.files]) : undefined
          )}`
        );
    }
    if (rows.length)
      lines.push(
        `### ${title}`,
        "",
        "| Project (pool) | Reference | native-dom | Reference time | Speed | Status |",
        "| --- | --- | ---: | ---: | ---: | --- |",
        ...rows,
        "",
        "<details>",
        "<summary>Test counts, timing ranges, CPU and memory</summary>",
        "",
        "Pairs show native-dom / reference. A single round cannot show variability.",
        "",
        "| Project (pool) | Reference | Planned rounds | Passed | Wall min–max (s) | Version |",
        "| --- | --- | ---: | ---: | ---: | --- |",
        ...timing,
        "",
        "Own cost = setup + DOM CPU. A/A shows baseline install differences only.",
        "",
        "| Project (pool) | Reference | Own cost | Ratio | Peak PSS (MB) | A/A wall, PSS |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
        ...resources,
        "",
        "</details>",
        ""
      );
  }
  if (differences.size)
    lines.push(
      "### Which tests differ",
      "",
      "The test files behind each “tests changed” or “different tests”, by their per-file fingerprints.",
      "",
      ...differences,
      ""
    );
  const recorded = entries.flatMap((entry) =>
    recordedFailures(entry).map(
      ({ side, test, runs, of }) =>
        `| ${entry.name} · ${entry.kind} | ${side} | \`${test.replaceAll("|", "\\|").replaceAll("`", "'")}\` | ${runs} of ${of} |`
    )
  );
  if (recorded.length)
    lines.push(
      "### Failures recorded",
      "",
      "Failures in runs that still counted: within each run's allowance (3 failures, or 0.1% of its tests), so they don't stop the benchmark or mark a comparison. Listed to look into.",
      "",
      "| Project | Side | Failure | Runs |",
      "| --- | --- | --- | ---: |",
      ...recorded,
      ""
    );
  const excluded = entries.flatMap(({ name, kind, excluded }) => {
    if (!excluded) return [];
    const references =
      Object.entries(excluded.byDom)
        .map(([dom, n]) => `${n} (${dom})`)
        .join(", ") || "0";
    return [
      `| ${name} · ${kind} | ${excluded.nativeDom} | ${references} | ${excluded.skipList} | ${excluded.excludedFiles} | ${excluded.runInPlace} |`
    ];
  });
  if (excluded.length)
    lines.push(
      "### Left out on every side",
      "",
      "Every side skips the same tests, so the timed workload covers less of the suite than these counts. Entries can name more than one test.",
      "",
      "| Project | native-dom fails | A reference fails | Skip list | Files excluded | Run in place |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
      ...excluded,
      ""
    );
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const json = args.find((arg) => arg.startsWith("--json="))?.slice("--json=".length);
  const [dir, commit] = args.filter((arg) => !arg.startsWith("--"));
  if (!dir) throw new Error("benchmark-summary: give the results directory");
  const entries = summarize(dir);
  if (json) writeFileSync(json, `${JSON.stringify(entries, null, 2)}\n`);
  console.log(markdown(entries, commit));
}
