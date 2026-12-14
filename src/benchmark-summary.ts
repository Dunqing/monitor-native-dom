import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserRun } from "./browser-mode.js";
import type { BenchmarkPlan } from "./benchmark.js";
import type { NativeBinding } from "./realworld-install-check.js";
import type { OwnCostRun } from "./realworld-report.js";
import type { RunResult } from "./realworld-runner.js";

interface Report {
  nativeBinding?: NativeBinding;
  checkouts?: Record<string, { commit?: string }>;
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
  checkout?: string;
  build?: string;
  issues: string[];
}

export interface EntrySummary {
  kind: "suite" | "browser";
  name: string;
  sides: Record<string, Record<string, Measure>>;
  plan?: BenchmarkPlan;
  binding?: { commit?: string };
  invalidArtifacts?: string[];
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
        profile.failedTests?.length ||
        profile.acceptedFailures?.length ||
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
  let failedRuns = 0;
  for (const { round, run, report } of samples) {
    const { tests, workload } = run;
    if (participant && participant.dom !== ("dom" in run ? run.dom : run.mode)) {
      issues.add("unexpected environment");
    }
    if (
      run.exitCode !== 0 ||
      tests?.failed ||
      ("dom" in run &&
        (run.unhandledErrors ||
          run.environmentError ||
          run.acceptedFailures?.length ||
          run.failedTests?.length ||
          run.timeouts))
    ) {
      issues.add(round ? "failed tests/run" : "warmup failed");
      if (round) failedRuns++;
    }
    if (!Number.isFinite(run.wallMs) || run.wallMs <= 0) issues.add("invalid time");
    if (!tests?.passed || !tests.total) issues.add("missing counts");
    if (
      plan?.runner === "vitest" &&
      (!workload?.digest || !workload.pools?.length || workload.count !== tests?.total)
    )
      issues.add("unverified tests");
    if (tests)
      workloads.add(
        [tests.passed, tests.failed, tests.skipped, tests.todo, tests.total, workload?.digest].join(
          ":"
        )
      );
    const actual = workload?.pools?.join(",");
    if (actual) pools.add(actual);
    if (
      side === "realm" &&
      (workload?.domPools ?? workload?.pools)?.join(",") !== "native-dom-vm-forks"
    ) {
      issues.add("pool mismatch");
    }
    if ("mode" in run && (side === "main" || side === "aa") && actual !== "threads")
      issues.add("pool mismatch");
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
    workload: [...workloads][0],
    checkout: [...checkouts][0],
    build: [...builds][0]
  };
}

const fileName =
  /^(suite|browser)-(.+?)-(?:plan|(main|aa|chromium|realm|happy-dom|jsdom|vm-native-dom|vm-happy-dom|vm-jsdom)-(\d+))\.json$/;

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
  const { pools, domPools } = workload;
  return (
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
        : ["happy-dom", "jsdom"].includes(side)
          ? "main"
          : side;
      (summary.sides[group] ??= {})[dom] = measure(runs, side, summary);
    }
    return summary;
  });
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

export const comparisonGroups = [
  ["main", "Project pool / Jest"],
  ["vm", "Matched vmForks"],
  ["realm", "End-to-end: realmPool vs project pool"],
  ["browser", "Browser mode vs Chromium"]
] as const;

type ComparisonGroup = (typeof comparisonGroups)[number][0];

export function* comparisons(entries: EntrySummary[], group: ComparisonGroup, commit?: string) {
  for (const entry of entries) {
    const browser = entry.kind === "browser";
    if (browser !== (group === "browser")) continue;
    const { sides, plan } = entry;
    const refs = browser ? sides.chromium : group === "vm" ? sides.vm : sides.main;
    for (const variant of browser ? ["main", "realm"] : [group]) {
      const native = sides[variant]?.["native-dom"];
      if (!native && variant !== "main") continue;
      const aa = variant === "main" ? sides.aa?.["native-dom"] : undefined;
      const control = aa && !issues(native, aa, true).length ? aa : undefined;
      for (const ref of browser ? ["chromium"] : ["happy-dom", "jsdom"]) {
        const other = refs?.[ref];
        if (!other && !browser) continue;
        const reasons = issues(native, other, !browser && variant !== "realm");
        const expected = commit ?? entry.binding?.commit;
        if (expected && !native?.build?.startsWith(expected)) reasons.push("wrong build");
        const pool =
          variant === "realm" ? "realmPool" : (native?.pools ?? plan?.runner ?? "baseline");
        const invalidProfile = Boolean(native?.invalidProfile || other?.invalidProfile);
        yield { entry, pool, ref, native, other, control, reasons, invalidProfile };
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
  for (const [group, title] of comparisonGroups) {
    const rows: string[] = [];
    const timing: string[] = [];
    const resources: string[] = [];
    for (const { entry, pool, ref, native, other, control, reasons, invalidProfile } of comparisons(
      entries,
      group,
      commit
    )) {
      const speed = reasons.length ? "–" : ratio(other?.wallMs, native?.wallMs);
      const cost = reasons.length ? "–" : ratio(other?.ownCostMs, native?.ownCostMs);
      const status = [...reasons, ...(invalidProfile ? ["invalid CPU profile"] : [])].join(", ");
      const pair = `| ${entry.name} (${pool}) | ${ref} |`;
      const { plan } = entry;
      const rounds = `${plan?.rounds ?? "?"}${plan?.warmup === false ? " no warmup" : ""}`;
      const aa = control
        ? `${percent(control.wallMs, native?.wallMs)}, ${percent(control.peakPssMB, native?.peakPssMB)}`
        : "–";
      rows.push(
        `${pair} ${seconds(native?.wallMs)} | ${seconds(other?.wallMs)} | ${speed} | ${status || "OK"} |`
      );
      timing.push(
        `${pair} ${rounds} | ${native?.passed ?? "–"} / ${other?.passed ?? "–"} | ${range(native)} / ${range(other)} |`
      );
      resources.push(
        `${pair} ${seconds(native?.ownCostMs)} / ${seconds(other?.ownCostMs)} | ${cost} | ${native?.peakPssMB?.toFixed(0) ?? "–"} / ${other?.peakPssMB?.toFixed(0) ?? "–"} | ${aa} |`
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
        "| Project (pool) | Reference | Planned rounds | Passed | Wall min–max (s) |",
        "| --- | --- | ---: | ---: | ---: |",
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
