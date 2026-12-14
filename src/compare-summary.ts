import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserRun } from "./browser-mode.js";
import type { ComparisonPlan } from "./compare.js";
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
  plan?: ComparisonPlan;
  binding?: { commit?: string };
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
  profiles: OwnCostRun[];
  checkout?: string;
  binding?: NativeBinding;
}

function measure(samples: Sample[], side: string, plan?: ComparisonPlan): Measure {
  const timed = samples.filter((sample) => sample.round > 0);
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
  for (const { round, run, binding, checkout } of samples) {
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
      (!workload?.digest || !workload.pools.length || workload.count !== tests?.total)
    )
      issues.add("unverified tests");
    if (tests)
      workloads.add(
        [tests.passed, tests.failed, tests.skipped, tests.todo, tests.total, workload?.digest].join(
          ":"
        )
      );
    if (workload) pools.add(workload.pools.join(","));
    if ("mode" in run && run.pool === "threads" && workload?.pools.join(",") !== "threads") {
      issues.add("pool mismatch");
    }
    if (binding)
      builds.add(
        [
          binding.commit,
          binding.profile,
          binding.features?.join(","),
          binding.bytes,
          binding.dirty
        ].join(":")
      );
    if (checkout) checkouts.add(checkout);
  }
  const [pool] = pools;
  if (workloads.size > 1) issues.add("tests changed");
  if (builds.size > 1 || checkouts.size > 1) issues.add("revision changed");
  if (pools.size > 1 || (side.startsWith("vm-") && pool !== "vmForks")) issues.add("pool mismatch");
  const wall = timed.map(({ run }) => run.wallMs);
  const pss = timed.flatMap(({ run }) => run.peakPssMB ?? []);
  const env = timed.flatMap(({ run }) => ("dom" in run ? (run.environmentMs ?? []) : []));
  const profiles = timed.flatMap((sample) => sample.profiles);
  const complete =
    timed.every(
      (sample) =>
        !participant ||
        (sample.profiles.length === participant.ownCostRuns &&
          sample.profiles.every(
            (profile) => profile.workload?.digest === sample.run.workload?.digest
          ))
    ) &&
    profiles.every(
      (profile) =>
        !profile.failed &&
        !profile.failedTests?.length &&
        !profile.acceptedFailures?.length &&
        !profile.missingWorkerProfiles &&
        !profile.unreadableWorkerProfiles
    );
  const envMs =
    env.length === timed.length
      ? median(env)
      : !env.length
        ? median(profiles.map((profile) => profile.environmentCpuMs))
        : undefined;
  const domMs = median(profiles.map((profile) => profile.domCpuMs));
  return {
    wallMs: median(wall),
    wallRangeMs: wall.length > 1 ? [Math.min(...wall), Math.max(...wall)] : undefined,
    peakPssMB: pss.length === timed.length ? median(pss) : undefined,
    ownCostMs: complete && envMs != null && domMs != null ? envMs + domMs : undefined,
    invalidProfile: !complete || undefined,
    passed: median(timed.flatMap(({ run }) => run.tests?.passed ?? [])),
    failedRuns,
    rounds: timed.length,
    issues: [...issues],
    pools: pool,
    workload: [...workloads][0],
    checkout: [...checkouts][0],
    build: [...builds][0]
  };
}

const fileName =
  /^(suite|browser)-(.+?)-(?:plan|(main|aa|chromium|realm|happy-dom|jsdom|vm-native-dom|vm-happy-dom|vm-jsdom)-(\d+))\.json$/;

export function summarize(dir: string): EntrySummary[] {
  const entries = new Map<string, { summary: EntrySummary; samples: Map<string, Sample[]> }>();
  for (const file of readdirSync(dir).sort()) {
    const match = fileName.exec(file);
    if (!match) continue;
    const [, kind, name, side, round] = match;
    const key = `${kind}-${name}`;
    const entry = entries.get(key) ?? {
      summary: { kind: kind as EntrySummary["kind"], name, sides: {} } as EntrySummary,
      samples: new Map<string, Sample[]>()
    };
    entries.set(key, entry);
    const report = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (!side) {
      entry.summary.plan = report;
      for (const item of (report as ComparisonPlan).sides) {
        const id = `${item.side}/${item.dom}`;
        if (!entry.samples.has(id)) entry.samples.set(id, []);
      }
      continue;
    }
    const data: Report = report;
    if (data.nativeBinding && side === "main")
      entry.summary.binding = { commit: data.nativeBinding.commit };
    for (const run of data.results ?? data.runs ?? []) {
      const dom = "dom" in run ? run.dom : run.mode;
      const id = `${side}/${dom}`;
      const samples = entry.samples.get(id) ?? [];
      samples.push({
        round: Number(round),
        run,
        profiles: data.ownCost?.runs?.filter((profile) => profile.dom === dom) ?? [],
        binding: data.nativeBinding,
        checkout: data.checkouts?.[name]?.commit
      });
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
      (summary.sides[group] ??= {})[dom] = measure(runs, side, summary.plan);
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

const seconds = (ms?: number) => (ms === undefined ? "–" : `${(ms / 1000).toFixed(2)} s`);
const wall = (value?: Measure) =>
  seconds(value?.wallMs) +
  (value?.wallRangeMs
    ? ` [${value.wallRangeMs.map((ms) => (ms / 1000).toFixed(2)).join("–")}]`
    : "");
const ratio = (other?: number, native?: number) =>
  !other || !native ? "–" : `${(other / native).toFixed(2)}x`;
const percent = (aa?: number, main?: number) =>
  !aa || !main ? "–" : `${(((aa - main) / main) * 100).toFixed(1)}%`;

export function markdown(entries: EntrySummary[], commit?: string): string {
  const lines = [
    `## Benchmarks${commit ? ` at \`${commit.slice(0, 7)}\`` : ""}`,
    "",
    "Wall = median [min–max] in seconds. Ratios = reference ÷ native-dom. A/A compares baseline installs only. A single round cannot show variability.",
    ""
  ];
  for (const [group, title] of [
    ["main", "Project pool / Jest"],
    ["vm", "Matched vmForks"],
    ["realm", "End-to-end: realmPool vs project pool"],
    ["browser", "Browser mode vs Chromium"]
  ] as const) {
    const rows: string[] = [];
    for (const entry of entries) {
      const browser = entry.kind === "browser";
      if (browser !== (group === "browser")) continue;
      const { sides, plan } = entry;
      const refs = browser ? sides.chromium : group === "vm" ? sides.vm : sides.main;
      for (const variant of browser ? ["main", "realm"] : [group]) {
        const native = sides[variant]?.["native-dom"];
        if (!native && variant !== "main") continue;
        const baseline = variant === "main";
        const aa = sides.aa?.["native-dom"];
        const control =
          baseline && !issues(native, aa, true).length
            ? `${percent(aa.wallMs, native.wallMs)}, ${percent(aa.peakPssMB, native.peakPssMB)}`
            : "–";
        for (const ref of browser ? ["chromium"] : ["happy-dom", "jsdom"]) {
          const other = refs?.[ref];
          if (!other && !browser) continue;
          const reasons = issues(native, other, !browser && variant !== "realm");
          const expected = commit ?? entry.binding?.commit;
          if (expected && !native?.build?.startsWith(expected)) reasons.push("wrong build");
          const label =
            variant === "realm" ? "realmPool" : (native?.pools ?? plan?.runner ?? "baseline");
          const speed = reasons.length ? "–" : ratio(other?.wallMs, native?.wallMs);
          const cost = reasons.length ? "–" : ratio(other?.ownCostMs, native?.ownCostMs);
          if (native?.invalidProfile || other?.invalidProfile) reasons.push("invalid CPU profile");
          const cells = [
            `${entry.name} (${label})`,
            ref,
            `${plan?.rounds ?? "?"}${plan?.warmup === false ? " no warmup" : ""}`,
            `${native?.passed ?? "–"} / ${other?.passed ?? "–"}`,
            wall(native),
            wall(other),
            speed,
            `${seconds(native?.ownCostMs)} / ${seconds(other?.ownCostMs)}`,
            cost,
            `${native?.peakPssMB?.toFixed(0) ?? "–"} / ${other?.peakPssMB?.toFixed(0) ?? "–"}`,
            control,
            reasons.join(", ") || "OK"
          ];
          rows.push(`| ${cells.join(" | ")} |`);
        }
      }
    }
    if (rows.length)
      lines.push(
        `### ${title}`,
        "",
        "| Project (native pool) | Reference | Planned | Passed N / ref | Wall N | Wall ref | Speed | Own N / ref | Own ratio | Peak PSS MB N / ref | A/A wall, PSS | Status |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
        ...rows,
        ""
      );
  }
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const json = args.find((arg) => arg.startsWith("--json="))?.slice("--json=".length);
  const [dir, commit] = args.filter((arg) => !arg.startsWith("--"));
  if (!dir) throw new Error("compare-summary: give the results directory");
  const entries = summarize(dir);
  if (json) writeFileSync(json, `${JSON.stringify(entries, null, 2)}\n`);
  console.log(markdown(entries, commit));
}
