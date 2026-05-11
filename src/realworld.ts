import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

interface Suite {
  name: string;
  cwd: string;
  command: string[];
}

interface RunResult {
  suite: string;
  index: number;
  exitCode: number | null;
  wallMs: number;
  durationMs?: number;
  transformMs?: number;
  setupMs?: number;
  importMs?: number;
  testsMs?: number;
  environmentMs?: number;
  nativeDomSetupCount?: number;
  nativeDomSetupMs?: number;
  nativeDomPopulateGlobalMs?: number;
  nativeDomCreateWindowMs?: number;
  nativeDomHostCompatMs?: number;
  outputTail: string;
}

interface NativeDomVitestProfile {
  phase?: string;
  totalMs?: number;
  createWindowMs?: number;
  captureHostCompatMs?: number;
  installHostCompatMs?: number;
  populateGlobalMs?: number;
}

interface Summary {
  count: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

const defaultRoot = process.env.NATIVE_DOM_REALWORLD_ROOT ?? "/tmp/native-dom-realworld";

const suites: Suite[] = [
  {
    name: "chakra-react",
    cwd: join(defaultRoot, "chakra-ui"),
    command: [
      "pnpm",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.native-dom.config.ts",
      "packages/react/__tests__",
      "--reporter=dot"
    ]
  },
  {
    name: "tanstack-react-query",
    cwd: join(defaultRoot, "tanstack-query", "packages", "react-query"),
    command: ["pnpm", "exec", "vitest", "run", "--config", "vitest.native-dom.config.ts", "--reporter=dot"]
  },
  {
    name: "tanstack-solid-query",
    cwd: join(defaultRoot, "tanstack-query", "packages", "solid-query"),
    command: ["pnpm", "exec", "vitest", "run", "--config", "vitest.native-dom.config.ts", "--reporter=dot"]
  },
  {
    name: "nuxt-ui",
    cwd: join(defaultRoot, "nuxt-ui"),
    command: ["pnpm", "exec", "vitest", "run", "--config", "vitest.native-dom.config.ts", "--reporter=dot"]
  }
];

const options = parseArguments(process.argv.slice(2));
const selectedSuites = selectSuites(options.suiteNames);
const results: RunResult[] = [];

for (const suite of selectedSuites) {
  if (!existsSync(suite.cwd)) {
    console.warn(`skip ${suite.name}: missing ${suite.cwd}`);
    continue;
  }

  console.log(`\n${suite.name}`);
  for (let runIndex = 0; runIndex < options.warmupRuns + options.runs; runIndex++) {
    const isWarmup = runIndex < options.warmupRuns;
    const result = runSuite(suite, runIndex - options.warmupRuns + 1);
    const label = isWarmup ? "warmup" : `run ${result.index}`;
    console.log(formatRun(label, result));

    if (result.exitCode !== 0) {
      console.error(result.outputTail);
      process.exitCode = 1;
      break;
    }

    if (!isWarmup) {
      results.push(result);
    }
  }
}

if (results.length > 0) {
  if (options.json) {
    console.log(JSON.stringify({ results, summaries: summarizeSuites(results) }, null, 2));
  } else {
    printSummary(results);
  }
}

function runSuite(suite: Suite, index: number): RunResult {
  const [command, ...args] = suite.command;
  const start = performance.now();
  const result = spawnSync(command, args, {
    cwd: suite.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      ...options.env
    },
    maxBuffer: 128 * 1024 * 1024
  });
  const wallMs = performance.now() - start;
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const nativeDomProfile = summarizeNativeDomProfiles(parseNativeDomProfiles(output));
  return {
    suite: suite.name,
    index,
    exitCode: result.status,
    wallMs,
    ...parseVitestDuration(output),
    ...nativeDomProfile,
    outputTail: tail(output, 80)
  };
}

function parseVitestDuration(output: string): Partial<RunResult> {
  const durationMatch = /Duration\s+([\d.]+)(ms|s)\s+\(([^)]*)\)/.exec(output);
  if (!durationMatch) {
    return {};
  }

  const values: Partial<RunResult> = {
    durationMs: toMilliseconds(durationMatch[1], durationMatch[2])
  };

  for (const segment of durationMatch[3].split(",")) {
    const match = /\s*([a-zA-Z]+)\s+([\d.]+)(ms|s)\s*/.exec(segment);
    if (!match) {
      continue;
    }
    const metric = `${match[1]}Ms` as keyof RunResult;
    if (isTimingMetric(metric)) {
      values[metric] = toMilliseconds(match[2], match[3]);
    }
  }

  return values;
}

function parseNativeDomProfiles(output: string): NativeDomVitestProfile[] {
  const profiles: NativeDomVitestProfile[] = [];
  for (const line of output.split(/\r?\n/)) {
    const json = line.match(/\[native-dom:vitest-profile\]\s+(\{.*\})/)?.[1];
    if (!json) {
      continue;
    }
    try {
      profiles.push(JSON.parse(json) as NativeDomVitestProfile);
    } catch {
      // Keep benchmark parsing resilient to partial worker output.
    }
  }
  return profiles;
}

function summarizeNativeDomProfiles(profiles: NativeDomVitestProfile[]): Partial<RunResult> {
  const setupProfiles = profiles.filter((profile) => profile.phase === "setup");
  if (setupProfiles.length === 0) {
    return {};
  }

  return {
    nativeDomSetupCount: setupProfiles.length,
    nativeDomSetupMs: sumProfileTiming(setupProfiles, "totalMs"),
    nativeDomPopulateGlobalMs: sumProfileTiming(setupProfiles, "populateGlobalMs"),
    nativeDomCreateWindowMs: sumProfileTiming(setupProfiles, "createWindowMs"),
    nativeDomHostCompatMs:
      sumProfileTiming(setupProfiles, "captureHostCompatMs") +
      sumProfileTiming(setupProfiles, "installHostCompatMs")
  };
}

function sumProfileTiming(
  profiles: NativeDomVitestProfile[],
  field: keyof NativeDomVitestProfile
): number {
  return profiles.reduce((total, profile) => {
    const value = profile[field];
    return total + (typeof value === "number" ? value : 0);
  }, 0);
}

function isTimingMetric(metric: keyof RunResult): metric is keyof Pick<
  RunResult,
  | "transformMs"
  | "setupMs"
  | "importMs"
  | "testsMs"
  | "environmentMs"
  | "nativeDomSetupMs"
  | "nativeDomPopulateGlobalMs"
  | "nativeDomCreateWindowMs"
  | "nativeDomHostCompatMs"
> {
  return (
    metric === "transformMs" ||
    metric === "setupMs" ||
    metric === "importMs" ||
    metric === "testsMs" ||
    metric === "environmentMs" ||
    metric === "nativeDomSetupMs" ||
    metric === "nativeDomPopulateGlobalMs" ||
    metric === "nativeDomCreateWindowMs" ||
    metric === "nativeDomHostCompatMs"
  );
}

function toMilliseconds(value: string, unit: string): number {
  const numeric = Number(value);
  return unit === "s" ? numeric * 1000 : numeric;
}

function selectSuites(names: string[]): Suite[] {
  if (names.length === 0) {
    return suites;
  }

  const selected = new Set(names);
  const found = suites.filter((suite) => selected.has(suite.name));
  const missing = [...selected].filter((name) => !suites.some((suite) => suite.name === name));
  if (missing.length > 0) {
    throw new Error(`Unknown suite(s): ${missing.join(", ")}. Known suites: ${suites.map((suite) => suite.name).join(", ")}`);
  }
  return found;
}

function parseArguments(args: string[]): {
  runs: number;
  warmupRuns: number;
  suiteNames: string[];
  json: boolean;
  env: Record<string, string>;
} {
  const parsed = {
    runs: 5,
    warmupRuns: 1,
    suiteNames: [] as string[],
    json: false,
    env: {} as Record<string, string>
  };

  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    const [name, value] = splitOption(arg);
    switch (name) {
      case "--runs":
        parsed.runs = positiveInteger(value, "--runs");
        break;
      case "--warmup":
        parsed.warmupRuns = positiveInteger(value, "--warmup");
        break;
      case "--suite":
        parsed.suiteNames.push(...value.split(",").filter(Boolean));
        break;
      case "--env": {
        const separator = value.indexOf("=");
        if (separator === -1) {
          throw new Error("--env expects KEY=VALUE");
        }
        parsed.env[value.slice(0, separator)] = value.slice(separator + 1);
        break;
      }
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return parsed;
}

function splitOption(arg: string): [string, string] {
  const separator = arg.indexOf("=");
  return separator === -1 ? [arg, ""] : [arg.slice(0, separator), arg.slice(separator + 1)];
}

function positiveInteger(value: string | undefined, name: string): number {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    throw new Error(`${name} expects a non-negative integer`);
  }
  return numeric;
}

function summarizeSuites(results: RunResult[]): Record<string, Record<string, Summary>> {
  const bySuite = new Map<string, RunResult[]>();
  for (const result of results) {
    const suiteResults = bySuite.get(result.suite) ?? [];
    suiteResults.push(result);
    bySuite.set(result.suite, suiteResults);
  }

  const summaries: Record<string, Record<string, Summary>> = {};
  for (const [suite, suiteResults] of bySuite) {
    summaries[suite] = {};
    for (const metric of [
      "wallMs",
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
      "nativeDomHostCompatMs"
    ] as const) {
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

function summarize(values: number[]): Summary {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1]
  };
}

function percentile(sorted: number[], percentileValue: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * percentileValue) - 1);
  return sorted[Math.max(0, index)];
}

function printSummary(results: RunResult[]): void {
  const summaries = summarizeSuites(results);
  const rows = Object.entries(summaries).map(([suite, summary]) => [
    suite,
    String(summary.wallMs?.count ?? 0),
    formatMs(summary.wallMs?.median),
    formatMs(summary.wallMs?.p95),
    formatMs(summary.environmentMs?.median),
    formatMs(summary.transformMs?.median),
    formatMs(summary.setupMs?.median),
    formatMs(summary.importMs?.median),
    formatMs(summary.testsMs?.median),
    formatCount(summary.nativeDomSetupCount?.median),
    formatMs(summary.nativeDomSetupMs?.median),
    formatMs(summary.nativeDomPopulateGlobalMs?.median),
    formatMs(summary.nativeDomCreateWindowMs?.median),
    formatMs(summary.nativeDomHostCompatMs?.median)
  ]);

  printTable(
    [
      "suite",
      "runs",
      "wall med",
      "wall p95",
      "env med",
      "transform med",
      "setup med",
      "import med",
      "tests med",
      "nd setups",
      "nd setup med",
      "nd populate med",
      "nd window med",
      "nd host med"
    ],
    rows
  );
}

function printTable(headers: string[], rows: string[][]): void {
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

function formatRun(label: string, result: RunResult): string {
  return [
    `${label}:`,
    `exit=${result.exitCode ?? "signal"}`,
    `wall=${formatMs(result.wallMs)}`,
    `duration=${formatMs(result.durationMs)}`,
    `env=${formatMs(result.environmentMs)}`,
    `transform=${formatMs(result.transformMs)}`,
    `setup=${formatMs(result.setupMs)}`,
    `import=${formatMs(result.importMs)}`,
    `tests=${formatMs(result.testsMs)}`,
    `ndSetups=${formatCount(result.nativeDomSetupCount)}`,
    `ndSetup=${formatMs(result.nativeDomSetupMs)}`,
    `ndPopulate=${formatMs(result.nativeDomPopulateGlobalMs)}`
  ].join(" ");
}

function formatCount(value: number | undefined): string {
  return value === undefined ? "-" : String(Math.round(value));
}

function formatMs(value: number | undefined): string {
  if (value === undefined) {
    return "-";
  }
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${value.toFixed(0)}ms`;
}

function tail(output: string, lines: number): string {
  return output.split(/\r?\n/).slice(-lines).join("\n");
}
