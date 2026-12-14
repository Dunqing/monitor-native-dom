// Measures one suite or browser-mode project the way native-dom's README tables are
// measured (t520a at 2ea2d75): in rounds on one machine, interleaved across sides, the
// order rotated every round, after a warmup per side that is discarded.
//
//   compare -- --suite=<name> | --project=<name> --main=<install root> --aa=<install root>
//              --out=<dir> [--rounds=N] [--own-cost-runs=N] [--aa-own-cost]
//
// main: the install under test, with --compare (native-dom,
// happy-dom and jsdom, interleaved by the harness) and, unless ownCostRuns is 0, the
// profiled own-cost runs. aa: a second install of the same build, native-dom alone, with
// the comparison's known failures (--known-failures-for), so it runs the same tests: the
// A/A control. Each install has its own Vitest module cache (Jest cache directory), as
// bench:real:paired does; the main side's happy-dom and jsdom runs share main's.
//
// Browser projects use threads on main and aa, plus the project's own Chromium.
// All Vitest comparisons also run native-dom with realmPool() and a separate cache.
//
// Rounds and own-cost runs default to benchmarks/compare-plan.json. Every run writes
// <out>/<entry>-<side>-<round>.json (round 0 is the warmup), which compare-summary.ts reads.
// A failing run is recorded and the rounds go on; the exit code is 1 if any run failed.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { splitOption } from "./cli.js";
import { projectRoot } from "./realworld-native-dom.js";
import { suiteRunner } from "./realworld-runners.js";
import { suites } from "./realworld-suites.js";

export interface PlanEntry {
  rounds: number;
  ownCostRuns: number;
  aaOwnCost: boolean;
}

interface Plan {
  defaults: PlanEntry;
  suites: Record<string, Partial<PlanEntry>>;
  browser: { rounds: number; warmup: number };
}

export function readPlan(): Plan {
  return JSON.parse(
    readFileSync(join(projectRoot, "benchmarks", "compare-plan.json"), "utf8")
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

function parse(args: string[]) {
  const parsed: {
    suite?: string;
    project?: string;
    main?: string;
    aa?: string;
    out?: string;
    rounds?: number;
    ownCostRuns?: number;
    aaOwnCost?: boolean;
  } = {};
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg === "--aa-own-cost") {
      parsed.aaOwnCost = true;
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
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!parsed.suite === !parsed.project) {
    throw new Error("compare: give exactly one of --suite and --project");
  }
  if (!parsed.main || !parsed.aa || !parsed.out) {
    throw new Error("compare: --main, --aa and --out are required");
  }
  return parsed as typeof parsed & { main: string; aa: string; out: string };
}

let failed = false;

function run(script: string, args: string[], install: string | undefined, label: string) {
  console.log(`${new Date().toISOString().slice(11, 19)} ${label}`);
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", join(projectRoot, "src", script), ...args],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        ...(install ? { NATIVE_DOM_REALWORLD_INSTALL: install } : {}),
        INIT_CWD: undefined
      },
      stdio: "inherit"
    }
  );
  if (child.status !== 0) {
    failed = true;
    console.log(`${label} exited ${child.status ?? child.signal}`);
  }
}

function compareSuite(options: ReturnType<typeof parse>) {
  const name = options.suite!;
  const suite = suites.find((candidate) => candidate.name === name);
  if (!suite) throw new Error(`compare: no suite ${name}`);
  const planned = suitePlan(readPlan(), name);
  const rounds = options.rounds ?? planned?.rounds ?? 1;
  const ownCostRuns = options.ownCostRuns ?? planned?.ownCostRuns ?? 0;
  const aaOwnCost = options.aaOwnCost ?? planned?.aaOwnCost ?? false;
  const doms = comparedDoms.filter((dom) => suite.commands[dom]);
  if (doms.length < 2) throw new Error(`compare: ${name} runs on ${doms.join(", ")} only`);
  const runner = suiteRunner(suite);
  const installs = { main: options.main, aa: options.aa, realm: options.main };
  const sides: (keyof typeof installs)[] = ["main", "aa"];
  if (runner.name === "vitest") sides.push("realm");
  const json = (side: string, round: number) =>
    `--json=${join(options.out, `suite-${name}-${side}-${round}.json`)}`;
  const common = (side: keyof typeof installs) => [
    `--suite=${name}`,
    `--runner-arg=${runner.moduleCacheArg(installs[side], side === "realm" ? `realm-${name}` : name)}`,
    ...(side === "realm" ? ["--env=ND_COMPARE_POOL=realm"] : [])
  ];
  const ownCost = (runs: number) => (runs > 0 ? ["--own-cost", `--own-cost-runs=${runs}`] : []);
  for (const side of sides) {
    run(
      "realworld.ts",
      [...common(side), "--dom=native-dom", "--runs=0", "--warmup=1", json(side, 0)],
      installs[side],
      `${name} ${side} warmup`
    );
  }
  for (let round = 1; round <= rounds; round++) {
    for (const side of rotated(sides, round)) {
      const args =
        side === "main"
          ? ["--compare", ...ownCost(ownCostRuns)]
          : [
              "--dom=native-dom",
              `--known-failures-for=${doms.join(",")}`,
              ...ownCost(side === "realm" || aaOwnCost ? ownCostRuns : 0)
            ];
      run(
        "realworld.ts",
        [...common(side), ...args, "--runs=1", "--warmup=0", json(side, round)],
        installs[side],
        `${name} ${side} round ${round}/${rounds}`
      );
    }
  }
}

function compareProject(options: ReturnType<typeof parse>) {
  const name = options.project!;
  const { rounds: plannedRounds, warmup } = readPlan().browser;
  const rounds = options.rounds ?? plannedRounds;
  const sides = [
    { side: "main", mode: "native-dom", install: options.main },
    { side: "chromium", mode: "chromium", install: undefined },
    { side: "aa", mode: "native-dom", install: options.aa },
    { side: "realm", mode: "native-dom", install: options.main }
  ];
  for (let round = 1 - warmup; round <= rounds; round++) {
    for (const { side, mode, install } of rotated(sides, Math.max(round, 1))) {
      run(
        "browser-mode.ts",
        [
          `--project=${name}`,
          `--mode=${mode}`,
          ...(mode === "native-dom"
            ? [`--env=ND_COMPARE_POOL=${side === "realm" ? "realm" : "threads"}`]
            : []),
          "--runs=1",
          "--memory",
          `--json=${join(options.out, `browser-${name}-${side}-${Math.max(round, 0)}.json`)}`
        ],
        install,
        `${name} ${side} ${round < 1 ? "warmup" : `round ${round}/${rounds}`}`
      );
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const options = parse(process.argv.slice(2));
  mkdirSync(options.out, { recursive: true });
  if (options.suite) compareSuite(options);
  else compareProject(options);
  process.exitCode = failed ? 1 : 0;
}
