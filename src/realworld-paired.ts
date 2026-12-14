// Paired timing of two native-dom installs on the same suites, in one process tree on one
// machine: each round runs the base install, the head install and the head install again
// (the A/A control), in a rotating order, one bench:real run each. Ratios are taken per
// round, so drift over the job (thermal, noisy neighbours) cancels out of them.
//
//   bench:real:paired -- --suite=tanstack-react-query,lexical \
//     --base=<install root> --head=<install root> [--rounds=5] [--warmup=1] \
//     [--threshold=10] [--json=<path>]
//
// Install each root with `NATIVE_DOM_REALWORLD_INSTALL=<root> bench:real:install ...`.
// A suite is flagged when its median head/base ratio is past --threshold percent and
// further from 1 than any round's A/A ratio, and every round agrees on the sign.
// docs/design/regression-ci.md, "Paired timing", has the calibration.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { projectRoot } from "./realworld-native-dom.js";
import { splitOption } from "./cli.js";
import { suites } from "./realworld-suites.js";
import { suiteRunner } from "./realworld-runners.js";
import type { RunResult } from "./realworld-runner.js";
import { checkedBindingVariable } from "./realworld-install-check.js";

type Variant = "base" | "head" | "aa";
const variants: Variant[] = ["base", "head", "aa"];

export interface PairedRun {
  suite: string;
  variant: Variant;
  round: number;
  warmup: boolean;
  exitCode: number | null;
  wallMs?: number;
  peakPssMB?: number;
  anonHugePagesAtPeakPssMB?: number;
  passed?: number;
  workload?: string;
}

export interface PairedSuite {
  suite: string;
  rounds: number;
  medianMs: Record<Variant, number>;
  /** head/base per round, median, and the smallest and largest. */
  ratio: { median: number; min: number; max: number };
  /** aa/head per round: what the same build shows against itself. */
  aa: { median: number; min: number; max: number };
  verdict: "slower" | "faster" | "within noise" | "failed";
}

const here = dirname(fileURLToPath(import.meta.url));

export function summarizePaired(
  suite: string,
  runs: PairedRun[],
  thresholdPercent: number,
  expectedRounds?: number,
  expectedWarmups?: number
): PairedSuite {
  const suiteRuns = runs.filter((run) => run.suite === suite);
  const timed = suiteRuns.filter((run) => !run.warmup);
  const rounds = [...new Set(timed.map((run) => run.round))].sort((a, b) => a - b);
  const wall = (variant: Variant, round: number) =>
    timed.find((run) => run.variant === variant && run.round === round)?.wallMs;
  const ratios: number[] = [];
  const aa: number[] = [];
  for (const round of rounds) {
    const [base, head, again] = variants.map((variant) => wall(variant, round));
    if (base && head) ratios.push(head / base);
    if (head && again) aa.push(again / head);
  }
  const schedule =
    expectedRounds === undefined
      ? [...new Set(suiteRuns.map((run) => run.round))]
      : Array.from(
          { length: expectedRounds + (expectedWarmups ?? 0) },
          (_, i) => i + 1 - (expectedWarmups ?? 0)
        );
  const workload = suiteRuns[0]?.workload;
  const failed =
    !workload ||
    ratios.length === 0 ||
    aa.length === 0 ||
    suiteRuns.length !== schedule.length * variants.length ||
    schedule.some((round) =>
      variants.some(
        (variant) =>
          suiteRuns.filter((run) => run.round === round && run.variant === variant).length !== 1
      )
    ) ||
    suiteRuns.some(
      (run) =>
        run.exitCode !== 0 ||
        run.warmup !== run.round < 1 ||
        !Number.isFinite(run.wallMs) ||
        run.wallMs! <= 0 ||
        run.workload !== workload
    );
  const ratio = stats(ratios);
  const control = stats(aa);
  const effect = Math.abs(ratio.median - 1);
  // The largest deviation any round's A/A showed: what this job's noise can do on its own.
  const noise = Math.max(Math.abs(control.min - 1), Math.abs(control.max - 1));
  const sameSign = ratios.every((value) => value > 1) || ratios.every((value) => value < 1);
  const verdict = failed
    ? "failed"
    : effect * 100 > thresholdPercent && effect > noise && sameSign
      ? ratio.median > 1
        ? "slower"
        : "faster"
      : "within noise";
  return {
    suite,
    rounds: ratios.length,
    medianMs: Object.fromEntries(
      variants.map((variant) => [
        variant,
        median(
          rounds
            .map((round) => wall(variant, round))
            .filter((value): value is number => value !== undefined)
        )
      ])
    ) as Record<Variant, number>,
    ratio,
    aa: control,
    verdict
  };
}

function stats(values: number[]): { median: number; min: number; max: number } {
  return values.length === 0
    ? { median: NaN, min: NaN, max: NaN }
    : { median: median(values), min: Math.min(...values), max: Math.max(...values) };
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

// Checks an install once, as every bench:real run would, and returns the binding as
// JSON for checkedBindingVariable.
function checkInstall(install: string): string {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", join(here, "realworld-install-check.ts")],
    {
      cwd: resolve(here, ".."),
      env: {
        ...process.env,
        NATIVE_DOM_REALWORLD_INSTALL: install,
        [checkedBindingVariable]: undefined
      },
      encoding: "utf8"
    }
  );
  const output = child.stdout.trimEnd();
  if (child.status !== 0) {
    throw new Error(
      `paired: the install in ${install} failed its checks:\n${output}\n${child.stderr}`
    );
  }
  console.log(output.slice(0, output.lastIndexOf("\n")).trim());
  return output.slice(output.lastIndexOf("\n") + 1);
}

function runOnce(
  suite: string,
  variant: Variant,
  install: string,
  binding: string,
  round: number,
  warmup: boolean,
  scratch: string
): PairedRun {
  const runner = suiteRunner(suites.find((candidate) => candidate.name === suite) ?? {});
  const cacheArgs = [`--runner-arg=${runner.moduleCacheArg(install, `${suite}-${variant}`)}`];
  if (runner.name === "vitest") {
    cacheArgs.push(
      "--runner-arg=--no-cache",
      `--runner-arg=--reporter=${join(here, "benchmark-reporter.mjs")}`
    );
  }
  const json = join(scratch, `${suite}-${variant}-${round}.json`);
  rmSync(json, { force: true });
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(here, "realworld.ts"),
      `--suite=${suite}`,
      "--dom=native-dom",
      "--runs=1",
      "--warmup=0",
      `--json=${json}`,
      ...cacheArgs
    ],
    {
      cwd: resolve(here, ".."),
      env: {
        ...process.env,
        NATIVE_DOM_REALWORLD_INSTALL: install,
        [checkedBindingVariable]: binding,
        INIT_CWD: undefined
      },
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024
    }
  );
  const result = existsSync(json)
    ? (JSON.parse(readFileSync(json, "utf8")) as { results?: RunResult[] }).results?.[0]
    : undefined;
  const counts = result?.tests;
  const fingerprint = result?.workload;
  const valid =
    child.status === 0 &&
    result?.exitCode === 0 &&
    counts?.passed &&
    counts.total &&
    !counts.failed &&
    !result.unhandledErrors &&
    !result.environmentError &&
    !result.failedTests?.length &&
    !result.acceptedFailures?.length &&
    !result.timeouts &&
    (runner.name !== "vitest" ||
      (fingerprint?.digest && fingerprint.pools?.length && fingerprint.count === counts.total));
  const run: PairedRun = {
    suite,
    variant,
    round,
    warmup,
    exitCode: valid ? 0 : child.status || result?.exitCode || 1,
    workload: valid
      ? JSON.stringify([
          counts.passed,
          counts.total,
          counts.skipped,
          counts.todo,
          fingerprint?.digest,
          fingerprint?.pools
        ])
      : undefined,
    ...(result ? { wallMs: result.wallMs } : {}),
    ...(result?.peakPssMB !== undefined ? { peakPssMB: result.peakPssMB } : {}),
    ...(result?.anonHugePagesAtPeakPssMB !== undefined
      ? { anonHugePagesAtPeakPssMB: result.anonHugePagesAtPeakPssMB }
      : {}),
    ...(result?.tests ? { passed: result.tests.passed } : {})
  };
  if (!result || run.exitCode !== 0) {
    console.error(`${suite} ${variant} round ${round}: exit ${run.exitCode}`);
    console.error(`${child.stdout}\n${child.stderr}`.trim().split("\n").slice(-20).join("\n"));
  }
  return run;
}

function format(value: number): string {
  return `${value >= 1 ? "+" : ""}${((value - 1) * 100).toFixed(1)}%`;
}

function main(): void {
  const options = parseArguments(process.argv.slice(2));
  const scratch = join(projectRoot, "tmp", "realworld", "paired");
  mkdirSync(scratch, { recursive: true });
  const installs: Record<Variant, string> = {
    base: options.base,
    head: options.head,
    aa: options.aa || options.head
  };
  const bindings = new Map<string, string>();
  for (const install of new Set(Object.values(installs))) {
    bindings.set(install, checkInstall(install));
  }
  const runs: PairedRun[] = [];
  const summaries: PairedSuite[] = [];
  for (const suite of options.suites) {
    for (let round = 1 - options.warmup; round <= options.rounds; round++) {
      const warmup = round < 1;
      const offset = (round + options.warmup) % variants.length;
      const order = variants.map((_, i) => variants[(i + offset) % variants.length]!);
      for (const variant of order) {
        const run = runOnce(
          suite,
          variant,
          installs[variant],
          bindings.get(installs[variant])!,
          round,
          warmup,
          scratch
        );
        runs.push(run);
        console.log(
          `${suite} ${warmup ? "warmup" : `round ${round}`} ${variant}: ${run.wallMs === undefined ? "no result" : `${(run.wallMs / 1000).toFixed(2)} s`}${run.exitCode === 0 ? "" : ` (exit ${run.exitCode})`}`
        );
      }
    }
    const summary = summarizePaired(suite, runs, options.threshold, options.rounds, options.warmup);
    summaries.push(summary);
    console.log(
      `${suite}: head/base ${format(summary.ratio.median)} [${format(summary.ratio.min)}, ${format(summary.ratio.max)}], A/A ${format(summary.aa.median)} [${format(summary.aa.min)}, ${format(summary.aa.max)}]: ${summary.verdict}`
    );
  }
  if (options.json) {
    writeFileSync(
      options.json,
      JSON.stringify(
        {
          base: options.base,
          head: options.head,
          rounds: options.rounds,
          threshold: options.threshold,
          summaries,
          runs
        },
        null,
        2
      ) + "\n"
    );
  }
  if (
    summaries.some(
      ({ verdict }) => verdict === "failed" || (!options.reportOnly && verdict !== "within noise")
    )
  )
    process.exitCode = 1;
}

function parseArguments(args: string[]) {
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const options = {
    suites: [] as string[],
    base: "",
    head: "",
    aa: "",
    reportOnly: false,
    rounds: 5,
    warmup: 1,
    threshold: 10,
    json: undefined as string | undefined
  };
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg === "--report-only") {
      options.reportOnly = true;
      continue;
    }
    const [key, value] = splitOption(arg);
    if (key === "--suite") options.suites.push(...value.split(",").filter(Boolean));
    else if (key === "--base") options.base = resolve(cwd, value);
    else if (key === "--head") options.head = resolve(cwd, value);
    else if (key === "--aa") options.aa = resolve(cwd, value);
    else if (key === "--rounds") options.rounds = Number(value);
    else if (key === "--warmup") options.warmup = Number(value);
    else if (key === "--threshold") options.threshold = Number(value);
    else if (key === "--json") options.json = resolve(cwd, value);
    else throw new Error(`paired: unknown option ${arg}`);
  }
  if (options.suites.length === 0 || !options.base || !options.head) {
    throw new Error("paired: needs --suite, --base=<install root> and --head=<install root>");
  }
  for (const name of options.suites) {
    if (!suites.some((suite) => suite.name === name))
      throw new Error(`paired: unknown suite ${name}`);
  }
  if (!Number.isInteger(options.rounds) || options.rounds < 1) {
    throw new Error("paired: --rounds takes a positive integer");
  }
  if (!Number.isInteger(options.warmup) || options.warmup < 0) {
    throw new Error("paired: --warmup takes a nonnegative integer");
  }
  if (!Number.isFinite(options.threshold) || options.threshold < 0) {
    throw new Error("paired: --threshold takes a nonnegative number");
  }
  return options;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
