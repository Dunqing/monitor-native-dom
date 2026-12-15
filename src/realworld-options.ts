// bench:real's command-line options, parsed once on import, and suite selection.

import { resolve } from "node:path";
import {
  type DomEnvironment,
  type Ecosystem,
  type Suite,
  allDomEnvironments,
  domEnvironments,
  suites
} from "./realworld-suites.js";
import { type Shard, parseShard } from "./realworld-shard.js";
import { parseEnv } from "./realworld-env.js";
import { splitOption } from "./cli.js";
import { type NativeBinding } from "./realworld-install-check.js";

const vitestPools = ["threads", "forks", "vmThreads", "vmForks"] as const;

export const options = parseArguments(process.argv.slice(2));

export function selectSuites(names: string[]): Suite[] {
  const byName = new Set(names);
  const found = suites.filter((suite) => {
    if (byName.size > 0 && !byName.has(suite.name)) {
      return false;
    }
    if (suite.tier === "apps" && byName.size === 0 && !options.includeApps) {
      return false;
    }
    if (
      byName.size === 0 &&
      options.ecosystems.length === 0 &&
      !options.includeExtended &&
      suite.tier === "extended"
    ) {
      return false;
    }
    if (options.ecosystems.length > 0 && !options.ecosystems.includes(suite.ecosystem)) {
      return false;
    }
    return true;
  });
  const missing = [...byName].filter((name) => !suites.some((suite) => suite.name === name));
  if (missing.length > 0) {
    throw new Error(
      `Unknown suite(s): ${missing.join(", ")}. Known suites: ${suites.map((suite) => suite.name).join(", ")}`
    );
  }
  return found;
}

export function parseArguments(args: string[]): {
  runs: number;
  warmupRuns: number;
  suiteNames: string[];
  ecosystems: Ecosystem[];
  domEnvironments: DomEnvironment[];
  /**
   * --known-failures-for: the environments whose scoped known failures and excluded files
   * apply, when they differ from the run's own; an A/A run on native-dom alone sets the
   * comparison's environments, so it runs the same tests as the comparison does.
   */
  knownFailureDoms: DomEnvironment[] | undefined;
  includeExtended: boolean;
  includeApps: boolean;
  json: boolean;
  /** --json=<path>: writes the JSON report to this file instead of stdout. */
  jsonFile: string | undefined;
  list: boolean;
  runtimeProfile: boolean;
  /** Adds CPU-profiled runs that measure each DOM library's own cost. */
  ownCost: boolean;
  ownCostRuns: number;
  /** Jest suites: runs each profiled run as N consecutive --shard runs. */
  jestShards: number;
  keepProfiles: boolean;
  /**
   * --save-profiles=<dir>: moves the first passing profiled run's CPU profiles per DOM into
   * <dir>/<suite>-<dom>, for flamegraphs.
   */
  saveProfiles: string | undefined;
  allowDebugBinding: boolean;
  /** Lays out native-dom windows (NATIVE_DOM_LAYOUT=1); needs a layout binding. */
  layout: boolean;
  /** A JSON file of extra tests to skip per suite in this run; see skippedTests. */
  skipTests: string | undefined;
  env: Record<string, string>;
  /** --runner-arg: extra arguments for the suite's runner (Vitest or Jest), in every run. */
  runnerArgs: string[];
  /** --shard=i/n: runs only the i-th of n parts of each suite's test files. */
  shard: Shard | undefined;
} {
  const parsed = {
    runs: 5,
    warmupRuns: 1,
    suiteNames: [] as string[],
    ecosystems: [] as Ecosystem[],
    domEnvironments: ["native-dom"] as DomEnvironment[],
    knownFailureDoms: undefined as DomEnvironment[] | undefined,
    includeExtended: false,
    includeApps: false,
    json: false,
    jsonFile: undefined as string | undefined,
    list: false,
    runtimeProfile: false,
    ownCost: false,
    ownCostRuns: 1,
    jestShards: 1,
    keepProfiles: false,
    saveProfiles: undefined as string | undefined,
    allowDebugBinding: false,
    layout: false,
    skipTests: undefined as string | undefined,
    env: {} as Record<string, string>,
    runnerArgs: [] as string[],
    shard: undefined as Shard | undefined
  };

  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    if (arg === "--extended") {
      parsed.includeExtended = true;
      continue;
    }
    if (arg === "--apps") {
      parsed.includeApps = true;
      continue;
    }
    if (arg === "--compare") {
      parsed.domEnvironments = [...domEnvironments];
      continue;
    }
    if (arg === "--list") {
      parsed.list = true;
      continue;
    }
    if (arg === "--allow-debug-binding") {
      parsed.allowDebugBinding = true;
      continue;
    }
    if (arg === "--runtime-profile") {
      parsed.runtimeProfile = true;
      continue;
    }
    if (arg === "--own-cost") {
      parsed.ownCost = true;
      continue;
    }
    if (arg === "--keep-profiles") {
      parsed.keepProfiles = true;
      continue;
    }
    if (arg === "--layout") {
      parsed.layout = true;
      continue;
    }
    const [name, value] = splitOption(arg);
    switch (name) {
      case "--runs":
        parsed.runs = positiveInteger(value, "--runs");
        break;
      case "--save-profiles":
        parsed.saveProfiles = resolve(value);
        break;
      case "--jest-shards":
        parsed.jestShards = positiveInteger(value, "--jest-shards");
        break;
      case "--own-cost-runs":
        parsed.ownCost = true;
        parsed.ownCostRuns = positiveInteger(value, "--own-cost-runs");
        break;
      case "--warmup":
        parsed.warmupRuns = positiveInteger(value, "--warmup");
        break;
      case "--suite":
        parsed.suiteNames.push(...value.split(",").filter(Boolean));
        break;
      case "--ecosystem":
        parsed.ecosystems.push(...parseEcosystems(value));
        break;
      case "--dom":
        parsed.domEnvironments = parseDomEnvironments(value);
        break;
      case "--known-failures-for":
        parsed.knownFailureDoms = parseDomEnvironments(value);
        break;
      case "--json":
        if (!value) {
          throw new Error("--json= expects a file path");
        }
        parsed.json = true;
        // pnpm runs the script in packages/bench; resolve against the caller's directory.
        parsed.jsonFile = resolve(process.env.INIT_CWD ?? process.cwd(), value);
        break;
      case "--runner-arg":
        if (!value) {
          throw new Error("--runner-arg expects an argument, as in --runner-arg=--maxWorkers=2");
        }
        parsed.runnerArgs.push(value);
        break;
      case "--pool":
        // Vitest's worker pool for every side of the run; the vm pools make native-dom
        // run in realm mode (docs/design/realm-mode.md) and run happy-dom and jsdom as
        // Vitest's own vm pool does.
        if (!vitestPools.includes(value as (typeof vitestPools)[number])) {
          throw new Error(`--pool expects one of ${vitestPools.join(", ")}`);
        }
        parsed.runnerArgs.push(`--pool=${value}`);
        break;
      case "--shard":
        parsed.shard = parseShard(value);
        break;
      case "--skip-tests":
        parsed.skipTests = resolve(value);
        break;
      case "--env": {
        const [key, setting] = parseEnv(value);
        parsed.env[key] = setting;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return parsed;
}

function parseDomEnvironments(value: string): DomEnvironment[] {
  const valid = new Set<DomEnvironment>(allDomEnvironments);
  const parsed = value
    .split(",")
    .filter(Boolean)
    .map((dom) => {
      if (!valid.has(dom as DomEnvironment)) {
        throw new Error(
          `Unknown DOM environment: ${dom}. Known environments: ${[...valid].join(", ")}`
        );
      }
      return dom as DomEnvironment;
    });
  if (parsed.length === 0) {
    throw new Error("--dom expects at least one environment");
  }
  return [...new Set(parsed)];
}

function parseEcosystems(value: string): Ecosystem[] {
  const valid = new Set<Ecosystem>(["react", "vue", "solid", "svelte", "lit", "non-ui"]);
  return value
    .split(",")
    .filter(Boolean)
    .map((ecosystem) => {
      if (!valid.has(ecosystem as Ecosystem)) {
        throw new Error(
          `Unknown ecosystem: ${ecosystem}. Known ecosystems: ${[...valid].join(", ")}`
        );
      }
      return ecosystem as Ecosystem;
    });
}

function positiveInteger(value: string | undefined, name: string): number {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    throw new Error(`${name} expects a non-negative integer`);
  }
  return numeric;
}

// The binding's features as the run uses them: windows are laid out only when
// the binding has layout and the run turns it on, as the environments keep
// layout off by default (see docs/design/defaults.md).
export function effectiveFeatures(binding: NativeBinding | undefined): string[] {
  return (binding?.features ?? []).filter((feature) => feature !== "layout" || layoutEnabled());
}

export function layoutEnabled(): boolean {
  return (options.env.NATIVE_DOM_LAYOUT ?? process.env.NATIVE_DOM_LAYOUT) === "1" || options.layout;
}
