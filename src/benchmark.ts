import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpus, totalmem } from "node:os";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { failuresOf, runOutcome, type FailingRun, type RunOutcome } from "./benchmark-failures.js";
import { splitOption } from "./cli.js";
import { parseShard, type Shard } from "./realworld-shard.js";
import { projectRoot } from "./realworld-native-dom.js";
import { suiteRunner } from "./realworld-runners.js";
import { suites } from "./realworld-suites.js";

export interface PlanEntry {
  rounds: number;
  ownCostRuns: number;
  /** Keep CPU profiling for explicit requests in Actions. */
  profileOnDemand?: boolean;
  aaOwnCost: boolean;
  warmup: boolean;
  /**
   * Run every DOM a second time with Vitest's isolation off on the project's pool: happy-dom and
   * jsdom are realmPool's matched reference, and native-dom is compared with them like for like.
   */
  isolateOffBaseline: boolean;
  /**
   * Split the suite's test files into this many parts, each measured in its own job on every
   * side and merged afterwards (benchmark-merge.ts). Split suites leave own cost out.
   */
  shards?: number;
}

interface Plan {
  /** Suites that run on several DOMs but are left out of the benchmark, with why. */
  notBenchmarked?: Record<string, string>;
  defaults: PlanEntry;
  suites: Record<string, Partial<PlanEntry>>;
  browser: { rounds: number; warmup: boolean };
}

export function readPlan(): Plan {
  return JSON.parse(
    readFileSync(join(projectRoot, "benchmarks", "benchmark-plan.json"), "utf8")
  ) as Plan;
}

export function suitePlan(plan: Plan, suite: string): PlanEntry | undefined {
  const entry = plan.suites[suite];
  return entry ? { ...plan.defaults, ...entry } : undefined;
}

/** The sides in round `round` (1-based), rotated so each side goes first in turn. */
export function rotated<T>(sides: T[], round: number): T[] {
  const shift = (round - 1) % sides.length;
  return [...sides.slice(shift), ...sides.slice(0, shift)];
}

const comparedDoms = ["native-dom", "happy-dom", "jsdom"] as const;

export function parse(args: string[]) {
  const parsed: {
    suite?: string;
    project?: string;
    main?: string;
    aa?: string;
    out?: string;
    rounds?: number;
    ownCostRuns?: number;
    skipDeferredProfiles?: boolean;
    saveProfiles?: string;
    aaOwnCost?: boolean;
    vmForks?: boolean;
    /** One part of a suite the plan splits: its test files' i-th of n parts. */
    shard?: Shard;
  } = {};
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg === "--vm-forks") {
      parsed.vmForks = true;
      continue;
    }
    if (arg === "--aa-own-cost") {
      parsed.aaOwnCost = true;
      continue;
    }
    if (arg === "--skip-deferred-profiles") {
      parsed.skipDeferredProfiles = true;
      continue;
    }
    const [name, value] = splitOption(arg);
    switch (name) {
      case "--suite":
        parsed.suite = value;
        break;
      case "--project":
        parsed.project = value;
        break;
      case "--main":
        parsed.main = resolve(value);
        break;
      case "--aa":
        parsed.aa = resolve(value);
        break;
      case "--out":
        parsed.out = resolve(value);
        break;
      case "--rounds":
        parsed.rounds = Number(value);
        break;
      case "--own-cost-runs":
        parsed.ownCostRuns = Number(value);
        break;
      case "--save-profiles":
        parsed.saveProfiles = resolve(value);
        break;
      case "--shard":
        parsed.shard = parseShard(value);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!parsed.suite === !parsed.project) {
    throw new Error("benchmark: give exactly one of --suite and --project");
  }
  if (!parsed.main || !parsed.aa || !parsed.out) {
    throw new Error("benchmark: --main, --aa and --out are required");
  }
  if (parsed.main === parsed.aa) throw new Error("benchmark: use separate main and A/A installs");
  if (parsed.shard && !parsed.suite) throw new Error("benchmark: --shard is for suites only");
  for (const [key, minimum] of [
    ["rounds", 1],
    ["ownCostRuns", 0]
  ] as const) {
    const value = parsed[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || value < minimum)) {
      throw new Error(`benchmark: ${key} must be an integer >= ${minimum}`);
    }
  }
  return parsed as typeof parsed & { main: string; aa: string; out: string };
}

let failed = false;

/**
 * The job's deadline in epoch ms, from BENCHMARK_DEADLINE (epoch seconds), which the workflow
 * sets a margin before the job's own time limit. Without it (local runs) nothing is limited.
 */
export function deadlineOf(env: NodeJS.ProcessEnv = process.env) {
  const seconds = Number(env.BENCHMARK_DEADLINE);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

const minute = 60_000;

/**
 * One run's time limit in ms: three times the same side's warmup, at least 10 minutes, and never
 * past the deadline. Before a side's warmup is known only the deadline limits it.
 */
export function runLimit(now: number, deadline: number | undefined, warmupMs?: number) {
  const left = deadline === undefined ? undefined : Math.max(deadline - now, minute);
  const own = warmupMs === undefined ? undefined : Math.max(3 * warmupMs, 10 * minute);
  if (left === undefined) return own;
  return own === undefined ? left : Math.min(own, left);
}

/**
 * Whether the job can still finish before the deadline: the rounds left at the pace of the round
 * just run, then the profiled runs (each side's own-cost runs per round, at its warmup's pace
 * with half again for the profiler). A slow runner or a part too big fails here, minutes in,
 * instead of at the job's time limit hours later.
 */
export function projectedEnd(
  now: number,
  roundMs: number,
  roundsLeft: number,
  rounds: number,
  sideMs: { ms: number; ownCostRuns: number }[]
) {
  const profiles = sideMs.reduce((sum, { ms, ownCostRuns }) => sum + ms * ownCostRuns * 1.5, 0);
  return now + roundMs * roundsLeft + profiles * rounds;
}

// GNU timeout signals its whole process group, so the DOM's test workers stop with the run.
const hasTimeout = process.platform === "linux" && spawnSync("timeout", ["--version"]).status === 0;

function run(
  script: string,
  args: string[],
  install: string | undefined,
  label: string,
  limitMs?: number
) {
  console.log(`${new Date().toISOString().slice(11, 19)} ${label}`);
  const node = [process.execPath, "--import", "tsx", join(projectRoot, "src", script), ...args];
  const wrapped = limitMs !== undefined && hasTimeout;
  const [command, ...commandArgs] = wrapped
    ? ["timeout", "--kill-after=30", `${Math.ceil(limitMs / 1000)}s`, ...node]
    : node;
  const child = spawnSync(command!, commandArgs, {
    cwd: projectRoot,
    env: {
      ...process.env,
      ...(install ? { NATIVE_DOM_REALWORLD_INSTALL: install } : {}),
      INIT_CWD: undefined
    },
    stdio: "inherit",
    ...(limitMs !== undefined && !wrapped ? { timeout: limitMs } : {})
  });
  const timedOut =
    (wrapped && (child.status === 124 || child.status === 137)) ||
    (child.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  if (timedOut) console.log(`${label} timed out after ${Math.round((limitMs ?? 0) / minute)} min`);
  else if (child.status !== 0) console.log(`${label} exited ${child.status ?? child.signal}`);
  return { passed: child.status === 0 && !timedOut, timedOut };
}

// realmPool is native-dom's default pool, so its sides fail the job like the
// project pool's. The optional vm pools and native-dom with isolation off are
// compared in rows of their own, which a failure marks not comparable without
// failing the job.
export function failsJob(side: string) {
  return !side.startsWith("vm-") && side !== "noisolate-native-dom";
}

function fail(side: string, label: string) {
  if (failsJob(side)) failed = true;
  else console.log(`${label}: the ${side} pool failed; its rows are marked, the job goes on`);
}

export function suiteSides(options: ReturnType<typeof parse>) {
  const name = options.suite!;
  const suite = suites.find((candidate) => candidate.name === name);
  if (!suite) throw new Error(`benchmark: no suite ${name}`);
  const planned = suitePlan(readPlan(), name);
  const rounds = options.rounds ?? planned?.rounds ?? 1;
  // A part's profiles would cover only its files: split suites leave own cost out.
  const ownCostRuns = options.shard
    ? 0
    : (options.ownCostRuns ??
      (options.skipDeferredProfiles && planned?.profileOnDemand ? 0 : (planned?.ownCostRuns ?? 0)));
  const aaOwnCost = options.aaOwnCost ?? planned?.aaOwnCost ?? false;
  const doms = comparedDoms.filter((dom) => suite.commands[dom]);
  if (doms.length < 2) throw new Error(`benchmark: ${name} runs on ${doms.join(", ")} only`);
  const runner = suiteRunner(suite);
  const skipTests = join(projectRoot, "benchmarks", "benchmark-skip-tests.json");
  const participant = (side: string, dom: string, vm = false, isolateOff = false) => {
    const install = side === "aa" || side === "realm-aa" ? options.aa : options.main;
    return {
      side,
      dom,
      install,
      ownCostRuns:
        vm || isolateOff || side === "realm-aa" || (side === "aa" && !aaOwnCost) ? 0 : ownCostRuns,
      args: [
        `--suite=${name}`,
        `--dom=${dom}`,
        `--known-failures-for=${doms.join(",")}`,
        `--skip-tests=${skipTests}`,
        `--runner-arg=${runner.moduleCacheArg(install, `${name}-${side}`)}`,
        ...(runner.name === "vitest"
          ? [
              "--runner-arg=--no-cache",
              `--runner-arg=--reporter=${join(projectRoot, "src", "benchmark-reporter.mjs")}`
            ]
          : []),
        ...(vm ? ["--pool=vmForks"] : []),
        ...(isolateOff ? ["--runner-arg=--no-isolate"] : []),
        ...(side === "realm" || side === "realm-aa" ? ["--env=ND_COMPARE_POOL=realm"] : []),
        ...(options.shard ? [`--shard=${options.shard.index}/${options.shard.count}`] : []),
        "--warmup=0"
      ]
    };
  };
  const sides = doms.map((dom) => participant(dom === "native-dom" ? "main" : dom, dom));
  sides.push(participant("aa", "native-dom"));
  if (runner.name === "vitest") {
    // realmPool's own A/A control: the noise band for the realmPool rows.
    sides.push(participant("realm", "native-dom"), participant("realm-aa", "native-dom"));
    // Every DOM again with isolation off, on the project's pool: realmPool's matched reference,
    // and native-dom with isolation off compared like for like.
    if (planned?.isolateOffBaseline ?? false)
      sides.push(...doms.map((dom) => participant(`noisolate-${dom}`, dom, false, true)));
    if (options.vmForks) sides.push(...doms.map((dom) => participant(`vm-${dom}`, dom, true)));
  }
  return {
    rounds,
    warmup: planned?.warmup ?? true,
    sides,
    runner: runner.name,
    shard: options.shard
  };
}

function browserSides(options: ReturnType<typeof parse>) {
  const name = options.project!;
  const { rounds: plannedRounds, warmup } = readPlan().browser;
  const rounds = options.rounds ?? plannedRounds;
  const sides = ["main", "chromium", "aa", "realm", "realm-aa"].map((side) => {
    const dom = side === "chromium" ? "chromium" : "native-dom";
    return {
      side,
      dom,
      ownCostRuns: 0,
      install: side === "aa" || side === "realm-aa" ? options.aa : options.main,
      args: [
        `--project=${name}`,
        `--mode=${dom}`,
        "--memory",
        `--env=ND_COMPARE_POOL=${side === "chromium" ? side : side.startsWith("realm") ? "realm" : "threads"}`
      ]
    };
  });
  return { rounds, warmup, sides, runner: "vitest" as const };
}

export type BenchmarkPlan = {
  runner: "vitest" | "jest";
  separateProfiles?: boolean;
  /** Opaque runner and harness identity for cross-run comparisons. */
  environment?: string;
  nodeVersion?: string;
  /** A merged plan whose parts ran different Node releases: each part's, in order. */
  partNodeVersions?: string[];
  rounds: number;
  warmup: boolean;
  sides: { side: string; dom: string; ownCostRuns: number }[];
  /** A part's plan: which of the suite's parts it measured. */
  shard?: Shard;
  /** A merged plan: how many parts it combines. */
  shards?: number;
  /** A merged plan whose parts ran on different machines: each part's environment, in order. */
  partEnvironments?: string[];
  /** The machine in readable form; `environment` hashes it with the lockfile. */
  machine?: Machine;
  /** A merged plan whose parts ran on different machines: each part's machine, in order. */
  partMachines?: Machine[];
};

export type Machine = { cpu: string; cores: number; memoryGB: number; image?: string };

export function currentMachine(): Machine {
  const { ImageOS, ImageVersion } = process.env;
  return {
    cpu: cpus()[0]?.model.trim() ?? "unknown",
    cores: cpus().length,
    memoryGB: Math.round(totalmem() / 2 ** 30),
    ...(ImageOS ? { image: ImageVersion ? `${ImageOS} ${ImageVersion}` : ImageOS } : {})
  };
}

export function describeMachine({ cpu, cores, memoryGB, image }: Machine) {
  return `${cpu} ×${cores}, ${memoryGB} GB${image ? `, ${image}` : ""}`;
}

// Flamegraphs need one profiled run per DOM of the project-pool comparison: the first round's.
const savedSides = new Set(["main", ...comparedDoms]);
export function saveProfilesArgs(root: string | undefined, side: string, round: number) {
  return root && round === 1 && savedSides.has(side) ? [`--save-profiles=${join(root, side)}`] : [];
}

/**
 * A timed report's outcome: tolerated when it failed and every run in it is tolerated, with
 * the failures by name; undefined when it can't be read.
 */
export function reportOutcome(
  file: string
): { outcome: RunOutcome; failures: string[] } | undefined {
  let runs: FailingRun[] | undefined;
  try {
    const report = JSON.parse(readFileSync(file, "utf8")) as {
      results?: FailingRun[];
      runs?: FailingRun[];
    };
    runs = report.results ?? report.runs;
  } catch {
    return undefined;
  }
  if (!Array.isArray(runs) || runs.length === 0) return undefined;
  const outcomes = runs.map(runOutcome);
  const outcome = outcomes.includes("failed")
    ? "failed"
    : outcomes.includes("tolerated")
      ? "tolerated"
      : "passed";
  return {
    outcome,
    failures: runs.flatMap((run) => (runOutcome(run) === "passed" ? [] : failuresOf(run)))
  };
}

function browserRunOf(file: string): {
  exitCode?: number | null;
  failedTests?: string[];
  acceptedFailures?: string[];
} {
  return (
    (JSON.parse(readFileSync(file, "utf8")) as { runs?: { exitCode?: number | null }[] })
      .runs?.[0] ?? {}
  );
}

/**
 * The tests a browser run failed, for comparing a round's sides. Chromium's accepted failures
 * count, so native-dom failing a test that is flaky on Chromium too still doesn't stop the job.
 */
export function roundFailedTests(
  dom: string,
  run: { failedTests?: string[]; acceptedFailures?: string[] } | undefined
): string[] {
  return [
    ...(run?.failedTests ?? []),
    ...(dom === "chromium" ? (run?.acceptedFailures ?? []) : [])
  ];
}

/**
 * Whether a round's failures stop the job: a native-dom side that fails the
 * job failed. In browser mode, a native-dom run whose failing tests Chromium
 * also failed in the same round doesn't count, so flaky tests and Chromium's
 * own failures don't stop it; one that failed with no test named does.
 */
export function stopsJob(failures: { side: string; dom: string; failedTests?: string[] }[]) {
  return nativeOnlyFailures(failures) !== undefined;
}

/**
 * The tests native-dom failed that Chromium passed in the same round, sorted;
 * undefined when no native-dom failure stops the job. A failure with no test
 * named counts, with nothing to list.
 */
export function nativeOnlyFailures(
  failures: { side: string; dom: string; failedTests?: string[] }[]
): string[] | undefined {
  const chromium = failures.find((failure) => failure.dom === "chromium");
  const reference = chromium?.failedTests ?? [];
  const onlyNative = (test: string) => !reference.some((other) => sameTest(test, other));
  const stopping = failures.filter(
    (failure) =>
      failure.dom === "native-dom" &&
      failsJob(failure.side) &&
      (!failure.failedTests?.length || failure.failedTests.some(onlyNative))
  );
  if (stopping.length === 0) return undefined;
  return [
    ...new Set(stopping.flatMap((failure) => (failure.failedTests ?? []).filter(onlyNative)))
  ].sort();
}

/**
 * Whether two "file > test" names are the same test. Chromium can run the project's own config,
 * whose root differs from the native-dom config's, so one file path may carry a longer prefix:
 * "src/components/a.spec.ts" and "components/a.spec.ts" name the same file.
 */
export function sameTest(a: string, b: string): boolean {
  const split = (name: string) => {
    const at = name.indexOf(" > ");
    return at < 0 ? [name, ""] : [name.slice(0, at), name.slice(at)];
  };
  const [fileA, testA] = split(a);
  const [fileB, testB] = split(b);
  if (testA !== testB) return false;
  return fileA === fileB || fileA.endsWith(`/${fileB}`) || fileB.endsWith(`/${fileA}`);
}

function benchmark(options: ReturnType<typeof parse>) {
  const entry = options.suite ? `suite-${options.suite}` : `browser-${options.project}`;
  const { rounds, warmup, sides, runner, shard } = options.suite
    ? suiteSides(options)
    : { ...browserSides(options), shard: undefined };
  if (
    readdirSync(options.out).some((file) => file.startsWith(`${entry}-`) && file.endsWith(".json"))
  ) {
    throw new Error(`benchmark: use a fresh output directory for ${entry}`);
  }
  const plan: BenchmarkPlan = {
    runner,
    separateProfiles: true,
    nodeVersion: process.version,
    machine: currentMachine(),
    environment: createHash("sha256")
      .update(
        JSON.stringify([
          process.version,
          process.platform,
          process.arch,
          process.env.ImageOS,
          process.env.ImageVersion,
          cpus()[0]?.model,
          cpus().length
        ])
      )
      .update(readFileSync(join(projectRoot, "pnpm-lock.yaml")))
      .update(readFileSync(join(projectRoot, "src", "benchmark.ts")))
      .digest("hex"),
    rounds,
    warmup,
    sides: sides.map(({ side, dom, ownCostRuns }) => ({ side, dom, ownCostRuns })),
    ...(shard ? { shard } : {})
  };
  writeFileSync(join(options.out, `${entry}-plan.json`), JSON.stringify(plan));
  console.log(`benchmark: ${entry} on ${describeMachine(plan.machine!)}, Node ${process.version}`);
  const profiles: {
    args: string[];
    install: string;
    side: string;
    file: string;
    label: string;
  }[] = [];
  const deadline = deadlineOf();
  const stopped = new Set<string>();
  // Each side's first run, warmup or round 1: the pace its later runs are held to.
  const firstMs = new Map<string, number>();
  for (let round = warmup ? 0 : 1; round <= rounds; round++) {
    // This round's failed sides, and the tests each browser run failed.
    const failures: { side: string; dom: string; failedTests?: string[] }[] = [];
    const roundStart = Date.now();
    const position = Math.floor(Math.max(0, round - 1) * Math.max(1, sides.length / rounds)) + 1;
    for (const { side, dom, install, args, ownCostRuns } of rotated(sides, position)) {
      // A side that doesn't fail the job and hit its time limit sits out the rounds left.
      if (stopped.has(side)) continue;
      const prefix = join(options.out, `${entry}-${side}-${round}`);
      const file = `${prefix}.json`;
      const label = `${entry} ${side} ${round ? `round ${round}/${rounds}` : "warmup"}`;
      const started = Date.now();
      const { passed, timedOut } = run(
        options.suite ? "realworld.ts" : "browser-mode.ts",
        [...args, "--runs=1", `--json=${file}`],
        install,
        label,
        runLimit(started, deadline, firstMs.get(side))
      );
      if (!firstMs.has(side)) firstMs.set(side, Date.now() - started);
      if (timedOut) {
        // A hung run or a runner far slower than this side's first run: the rounds left
        // would take as long, so the job stops here and names the run.
        console.log(
          `${entry}: ${label} hit its time limit (three times this side's first run, or the job's deadline); ${failsJob(side) ? "stopping" : `${side} sits out the rounds left, its rows marked`}. The run hung or the runner slowed down; re-run the job.`
        );
        fail(side, label);
        if (!failsJob(side)) {
          stopped.add(side);
          continue;
        }
        return;
      }
      let ok = passed;
      const browserRun = options.project && existsSync(file) ? browserRunOf(file) : undefined;
      const failedTests = roundFailedTests(dom, browserRun);
      // A run whose few failures leave its time standing is recorded, not failed (see
      // benchmark-failures.ts); Chromium's failing tests still go on the round's list, which
      // only a native-dom failure that stops the job is compared with.
      const outcome = existsSync(file) ? reportOutcome(file) : undefined;
      if (outcome?.outcome === "tolerated") {
        console.log(
          `${label}: ${outcome.failures.length} failure(s) recorded, within the allowance; the run counts:\n${outcome.failures.map((name) => `  ${name}`).join("\n")}`
        );
      }
      if (failedTests.length && (outcome?.outcome !== "tolerated" || dom === "chromium"))
        failures.push({ side, dom, failedTests });
      if (!existsSync(file)) {
        console.error(`Missing report: ${file}`);
        ok = false;
      } else if (outcome?.outcome === "tolerated") {
        ok = true;
      } else if (browserRun && browserRun.exitCode !== 0) {
        ok = false;
      }
      if (ok && round && ownCostRuns) {
        profiles.push({
          args: [
            ...args,
            "--runs=0",
            `--own-cost-runs=${ownCostRuns}`,
            ...saveProfilesArgs(options.saveProfiles, side, round)
          ],
          install,
          side,
          file: `${prefix}-profile.json`,
          label: `${label} profile`
        });
      }
      if (!ok) {
        fail(side, label);
        if (!failures.some((failure) => failure.side === side)) failures.push({ side, dom });
      }
    }
    // A native-dom failure the allowance doesn't cover ends the job after this
    // round: every side has run once more, so the log lists each side's
    // failures, and the summary marks the rounds left out. A reference DOM's
    // failure still fails the job but doesn't stop it: it marks only that
    // reference's rows, and the others still publish.
    const nativeOnly = nativeOnlyFailures(failures);
    if (nativeOnly) {
      if (round < rounds)
        console.log(
          `${entry}: native-dom failed in this round; stopping before the remaining rounds`
        );
      // Browser runs keep their output in the log file only: name what Chromium passed.
      if (options.project && nativeOnly.length > 0) {
        const chromium = failures.find((failure) => failure.dom === "chromium");
        console.log(
          `Failed on native-dom, passed on Chromium (which named ${chromium?.failedTests?.length ?? 0} failing tests this round):\n${nativeOnly.map((test) => `  ${test}`).join("\n")}`
        );
      }
      return;
    }
    if (deadline !== undefined && round < rounds) {
      const end = projectedEnd(
        Date.now(),
        Date.now() - roundStart,
        rounds - round,
        rounds,
        sides.map(({ side, ownCostRuns }) => ({ ms: firstMs.get(side) ?? 0, ownCostRuns }))
      );
      if (end > deadline) {
        const minutes = (ms: number) => Math.round(ms / minute);
        console.log(
          `${entry}: this round took ${minutes(Date.now() - roundStart)} min, so the ${rounds - round} left and the profiles need about ${minutes(end - Date.now())} min, but the job has ${minutes(deadline - Date.now())} min left; stopping. The runner is slow or the part is too big: re-run the job, or give the suite more parts.`
        );
        failed = true;
        return;
      }
    }
  }
  for (const { args, install, side, file, label } of profiles) {
    const { passed } = run(
      "realworld.ts",
      [...args, `--json=${file}`],
      install,
      label,
      runLimit(Date.now(), deadline)
    );
    if (!existsSync(file)) console.error(`Missing report: ${file}`);
    if (!passed || !existsSync(file)) fail(side, label);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const options = parse(process.argv.slice(2));
  mkdirSync(options.out, { recursive: true });
  benchmark(options);
  process.exitCode = failed ? 1 : 0;
}
