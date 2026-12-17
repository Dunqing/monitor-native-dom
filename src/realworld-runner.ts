// Runs one suite in one DOM environment, timed or CPU-profiled, checks the run
// against the suite's known failures and parses the runner's output.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs";
import { join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import {
  findPackage,
  happyDomJestModules,
  happyDomJestSuiteModules,
  projectRoot,
  suiteInstallPath
} from "./realworld-native-dom.js";
import { suiteRunner } from "./realworld-runners.js";
import { realmArgs } from "./benchmark-pool.js";
import {
  countRealmLeakWarnings,
  excludedFilesRan,
  countTimeouts,
  hasUnhandledErrors,
  parseTestCounts,
  parseWorkload,
  acceptedIn,
  splitFailedTests,
  unhandledErrorOrigins,
  type TestCounts
} from "./realworld-output.js";
import {
  type DomEnvironment,
  type ExcludedFile,
  type KnownFailure,
  type Suite,
  environmentModule,
  turboDomPackage
} from "./realworld-suites.js";
import { effectiveFeatures, options } from "./realworld-options.js";
import { shardArgument } from "./realworld-shard.js";
import { nativeBinding } from "./realworld-install-check.js";
import { formatRun, mergeCounters, sortedCounters } from "./realworld-report.js";
import { type PeakMemory, maxPeakMemory, startPeakMemorySampler } from "./realworld-memory.js";

export interface RunResult extends Partial<PeakMemory> {
  suite: string;
  dom: DomEnvironment;
  index: number;
  exitCode: number | null;
  wallMs: number;
  /** Extra runner arguments from --runner-arg. */
  runnerArgs?: string[];
  /** --shard's "i/n": the run covers only that part of the suite's files. */
  shard?: string;
  /** The runner's test counts, when it printed them. */
  tests?: TestCounts;
  workload?: ReturnType<typeof parseWorkload>;
  /** The DOM library's version as its package.json says, such as happy-dom 20.9.0. */
  domVersion?: string;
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
  runtimeProfileCount?: number;
  runtimeNativeCalls?: Record<string, number>;
  runtimeOperations?: Record<string, number>;
  runtimeWrappersCreated?: number;
  runtimeWrapperCacheHits?: number;
  runtimeWrapperDocumentHits?: number;
  runtimeWrapperKinds?: Record<string, number>;
  environmentError?: string;
  /** The last lines of output; left out when BENCHMARK_REDACT_OUTPUT=1. */
  outputTail?: string;
  /** Whether Vitest reported unhandled errors, which fail a run whatever its tests did. */
  unhandledErrors: boolean;
  /** Each unhandled error's class and the test file it came from (unhandledErrorOrigins). */
  unhandledErrorOrigins?: string[];
  /**
   * The unexpected failing tests the runner names, as "file > test" lines: the
   * ones that fail the run. The tail alone can hide them: long snapshot diffs
   * push earlier failures out of it.
   */
  failedTests: string[];
  /**
   * Known failures that run in place and failed, as accepted. The runner's
   * failed count in `tests` includes them.
   */
  acceptedFailures: string[];
  /** How many tests and hooks timed out, when any did. */
  timeouts?: number;
  /** How many retained-realm warnings native-dom printed, when it printed any. */
  realmLeakWarnings?: number;
  /** Set when a worker hit its limit of three warnings, so the count is a floor. */
  realmLeakCapped?: boolean;
  /** The whole output of a failing run, under tmp/realworld. */
  outputFile?: string;
}

export interface NativeDomVitestProfile {
  phase?: string;
  totalMs?: number;
  createWindowMs?: number;
  captureHostCompatMs?: number;
  installHostCompatMs?: number;
  populateGlobalMs?: number;
}

export interface RuntimeProfile {
  enabled?: boolean;
  nativeCalls?: Record<string, number>;
  operations?: Record<string, number>;
  wrappers?: {
    created?: number;
    cacheHits?: number;
    documentHits?: number;
    byKind?: Record<string, number>;
  };
}
const realworldConfigs = join(projectRoot, "benchmarks", "realworld-configs");
const cpuProfileExit = join(projectRoot, "src", "realworld-cpu-prof-exit.cjs");
const jestCpuProfile = join(projectRoot, "src", "realworld-jest-cpu-prof.cjs");

// Suites whose upstream config cannot select the environment through
// --environment get a config of their own from benchmarks/realworld-configs,
// copied next to their upstream config before each run.
export function copySuiteConfigs(suite: Suite): void {
  const directory = join(realworldConfigs, suite.name);
  if (!existsSync(directory)) {
    return;
  }
  for (const file of readdirSync(directory)) {
    copyFileSync(join(directory, file), join(suite.cwd, file));
    console.log(`  copied ${file} from benchmarks/realworld-configs/${suite.name}`);
  }
}

// One --own-cost run. Vitest suites run under --cpu-prof; Jest suites under the
// rotating in-process profiler (realworld-jest-cpu-prof.cjs), whose workers'
// --cpu-prof profiles are lost past about 100 MB, and as --jest-shards consecutive
// --shard runs when asked, combined into one result.
export function runProfiledSuite(
  suite: Suite,
  dom: DomEnvironment,
  index: number,
  suiteModules: string | undefined,
  directory: string
): RunResult {
  const nodeOptions = (...flags: string[]) =>
    [process.env.NODE_OPTIONS, `--require=${cpuProfileExit}`, ...flags].filter(Boolean).join(" ");
  if (suiteRunner(suite).cpuProfFlag) {
    return runSuite(suite, dom, index, suiteModules, {
      NODE_OPTIONS: nodeOptions("--cpu-prof", `--cpu-prof-dir=${directory}`)
    });
  }
  const env = {
    NODE_OPTIONS: nodeOptions(`--require=${jestCpuProfile}`),
    NATIVE_DOM_CPU_PROF_DIR: directory
  };
  const shards = options.jestShards;
  let combined: RunResult | undefined;
  for (let shard = 1; shard <= shards; shard++) {
    const part = runSuite(
      suite,
      dom,
      index,
      suiteModules,
      env,
      shards > 1 ? [shardArgument(options.shard, { index: shard, count: shards })!] : []
    );
    if (shards > 1) {
      console.log(`[${dom}] ${formatRun(`profiled run ${index} shard ${shard}/${shards}`, part)}`);
    }
    combined = combined
      ? {
          ...part,
          wallMs: combined.wallMs + part.wallMs,
          ...maxPeakMemory(combined, part),
          exitCode: combined.exitCode || part.exitCode,
          failedTests: [...combined.failedTests, ...part.failedTests],
          acceptedFailures: [...combined.acceptedFailures, ...part.acceptedFailures],
          unhandledErrors: combined.unhandledErrors || part.unhandledErrors,
          ...(combined.timeouts || part.timeouts
            ? { timeouts: (combined.timeouts ?? 0) + (part.timeouts ?? 0) }
            : {}),
          ...(combined.realmLeakWarnings || part.realmLeakWarnings
            ? {
                realmLeakWarnings:
                  (combined.realmLeakWarnings ?? 0) + (part.realmLeakWarnings ?? 0),
                realmLeakCapped: Boolean(combined.realmLeakCapped || part.realmLeakCapped)
              }
            : {}),
          environmentError: combined.environmentError ?? part.environmentError,
          // The last failing shard's output, as a failing run reports.
          outputTail:
            part.exitCode !== 0 || combined.exitCode === 0 ? part.outputTail : combined.outputTail,
          outputFile: part.outputFile ?? combined.outputFile
        }
      : part;
    // A shard that crashed (no failing tests to name) ends the run.
    if (
      part.environmentError ||
      (part.exitCode !== 0 && part.failedTests.length + part.acceptedFailures.length === 0)
    ) {
      break;
    }
  }
  return combined!;
}

export function runSuite(
  suite: Suite,
  dom: DomEnvironment,
  index: number,
  suiteModules: string | undefined,
  extraEnv: Record<string, string> = {},
  extraArgs: string[] = []
): RunResult {
  // Native-dom and happy-dom Jest paths point into the shared installs; use
  // the suite's copy.
  const localPath = (path: string) =>
    path.startsWith(happyDomJestModules + "/")
      ? join(happyDomJestSuiteModules(suite.name), relative(happyDomJestModules, path))
      : suiteModules
        ? suiteInstallPath(path, suiteModules)
        : path;
  const configuredCommand = suite.commands[dom];
  if (!configuredCommand) {
    throw new Error(`Suite ${suite.name} does not define a ${dom} command`);
  }
  const [command, ...configuredArgs] = configuredCommand.map(localPath);
  // runProfiledSuite passes its own --shard, composed with options.shard.
  const shardArgs = extraArgs.some((arg) => arg.startsWith("--shard"))
    ? []
    : [shardArgument(options.shard)].filter((arg) => arg !== undefined);
  let args = suiteRunner(suite).args(suite, dom, {
    configured: configuredArgs,
    knownFailures: knownFailureArgs(suite),
    excludedFiles: applicableExcludedFiles(suite),
    runnerArgs: options.runnerArgs,
    shard: shardArgs,
    extra: extraArgs
  });
  if (
    dom === "native-dom" &&
    options.env.ND_COMPARE_POOL === "realm" &&
    suiteRunner(suite).name === "vitest"
  ) {
    args = realmArgs(suite.cwd, args, localPath(environmentModule(dom)));
  }
  const stopSampler = startPeakMemorySampler();
  const start = performance.now();
  const result = spawnSync(command, args, {
    cwd: suite.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      // Enabled for every DOM so a happy-dom or jsdom run that actually loads
      // native-dom, or a native-dom run that does not, is detected from its
      // setup profiles.
      NATIVE_DOM_VITEST_PROFILE: process.env.NATIVE_DOM_VITEST_PROFILE ?? "1",
      // Lets a suite's config select the environment itself, for configs where
      // the --environment flag does not apply, such as Vitest projects that set
      // their own environment.
      NATIVE_DOM_REALWORLD_DOM: dom,
      // The excluded files' globs, for configs whose Vitest projects --exclude doesn't reach.
      NATIVE_DOM_REALWORLD_EXCLUDE: JSON.stringify(
        applicableExcludedFiles(suite).map(({ glob }) => glob)
      ),
      NATIVE_DOM_REALWORLD_ENVIRONMENT:
        dom === "happy-dom" && suite.ownHappyDom ? "happy-dom" : localPath(environmentModule(dom)),
      ...(dom === "native-dom" && options.runtimeProfile ? { NATIVE_DOM_RUNTIME_STATS: "1" } : {}),
      ...(dom === "native-dom" && options.layout ? { NATIVE_DOM_LAYOUT: "1" } : {}),
      ...suite.env?.[dom],
      ...options.env,
      ...extraEnv
    },
    maxBuffer: 128 * 1024 * 1024
  });
  const wallMs = performance.now() - start;
  const peakMemory = stopSampler();
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const realmLeaks = countRealmLeakWarnings(output);
  // Keep a failing run's whole output, with every failure's assertion.
  let outputFile: string | undefined;
  if (result.status !== 0) {
    const directory = join(projectRoot, "tmp", "realworld");
    mkdirSync(directory, { recursive: true });
    outputFile = join(directory, `${suite.name}-${dom}-${index}.log`);
    writeFileSync(outputFile, output);
  }
  const nativeDomProfile = summarizeNativeDomProfiles(
    parseTaggedJson<NativeDomVitestProfile>(output, "vitest-profile")
  );
  const runtimeProfile = summarizeRuntimeProfiles(
    parseTaggedJson<RuntimeProfile>(output, "runtime-profile")
  );
  const failures = splitFailedTests(
    suiteRunner(suite).failedTests(output),
    acceptedIn(applicableKnownFailures(suite), dom)
  );
  const workload = parseWorkload(output);
  const environment = environmentCheck(
    suite,
    dom,
    result.status,
    nativeDomProfile.nativeDomSetupCount ?? 0
  );
  // An excluded file that ran anyway: a config whose Vitest projects ignore --exclude and
  // NATIVE_DOM_REALWORLD_EXCLUDE both. The run doesn't cover the suite it says it does.
  const strayFiles = excludedFilesRan(
    applicableExcludedFiles(suite).map(({ glob }) => glob),
    workload?.files ? Object.keys(workload.files) : undefined
  );
  return {
    suite: suite.name,
    dom,
    index,
    exitCode: result.status,
    wallMs,
    ...peakMemory,
    ...(options.runnerArgs.length > 0 ? { runnerArgs: options.runnerArgs } : {}),
    ...(options.shard ? { shard: `${options.shard.index}/${options.shard.count}` } : {}),
    tests: parseTestCounts(output),
    workload,
    domVersion: domVersion(suite, dom, suiteModules),
    ...parseVitestDuration(output),
    ...parseVitestPhases(output),
    ...nativeDomProfile,
    ...environment,
    ...(!environment.environmentError && strayFiles.length > 0
      ? {
          environmentError: `excluded files ran: ${strayFiles.join(", ")}; the suite's config must apply NATIVE_DOM_REALWORLD_EXCLUDE to its Vitest projects, which --exclude doesn't reach`
        }
      : {}),
    ...runtimeProfile,
    // Public CI logs and report artifacts can't carry native-dom's stack traces.
    ...(redactOutput() ? {} : { outputTail: tail(output, 80) }),
    unhandledErrors: hasUnhandledErrors(output),
    ...(unhandledErrorOrigins(output).length > 0
      ? { unhandledErrorOrigins: unhandledErrorOrigins(output) }
      : {}),
    ...(countTimeouts(output) > 0 ? { timeouts: countTimeouts(output) } : {}),
    ...(realmLeaks.count > 0
      ? { realmLeakWarnings: realmLeaks.count, realmLeakCapped: realmLeaks.lowerBound }
      : {}),
    failedTests: failures.unexpected,
    acceptedFailures: failures.accepted,
    outputFile
  };
}

export function redactOutput() {
  return process.env.BENCHMARK_REDACT_OUTPUT === "1";
}

// Logs a run and reports whether it passed, accepting known failures that run
// in place. A failing run sets the exit code.
export function checkRun(suite: Suite, result: RunResult, label: string): boolean {
  if (
    result.exitCode !== 0 &&
    // Unhandled errors still fail the run.
    !result.unhandledErrors &&
    onlyAcceptedFailures(result)
  ) {
    result.exitCode = 0;
  }
  if (result.exitCode === 0 && result.acceptedFailures.length > 0) {
    console.log(
      `  ${result.acceptedFailures.length} accepted known failures: ${result.acceptedFailures.join(", ")}`
    );
  }
  console.log(`[${result.dom}] ${formatRun(label, result)}`);

  if (result.environmentError) {
    console.error(`${suite.name} [${result.dom}]: ${result.environmentError}`);
    process.exitCode = 1;
    return false;
  }
  if (result.exitCode !== 0) {
    if (result.outputTail !== undefined) console.error(result.outputTail);
    else
      console.error(
        `  output withheld (BENCHMARK_REDACT_OUTPUT=1); the full log is ${result.outputFile ? relative(projectRoot, result.outputFile) : "not kept"}`
      );
    if (result.unhandledErrorOrigins?.length) {
      console.error(`\nunhandled errors, by class and origin:`);
      for (const origin of result.unhandledErrorOrigins) console.error(`  ${origin}`);
    } else if (result.unhandledErrors) {
      console.error(`\nunhandled errors reported, origin not named`);
    }
    if (result.failedTests.length > 0) {
      console.error(`\n${result.failedTests.length} unexpected failing tests:`);
      for (const test of result.failedTests) {
        console.error(`  ${test}`);
      }
    }
    // Known failures that ran in place failed too; they don't fail the run.
    if (result.acceptedFailures.length > 0) {
      console.error(`\n${result.acceptedFailures.length} accepted known failures, not counted:`);
      for (const test of result.acceptedFailures) {
        console.error(`  ${test}`);
      }
    }
    if (result.outputFile) {
      console.error(`full output: ${result.outputFile}`);
    }
    process.exitCode = 1;
    return false;
  }
  return true;
}

// The package directories whose frames count as the DOM library's in an
// --own-cost profile: the library the run's environment loads and the closure
// of its dependencies. For Jest suites the root is the environment package,
// whose lifecycle counts as environment time, and the closure stops at Jest's
// own packages (jest-environment-node, jest-mock, jest-util, ...).
export function domLibraryDirs(
  suite: Suite,
  dom: DomEnvironment,
  suiteModules: string | undefined
): { dirs: string[]; environmentDirs: string[] } {
  const root = domLibraryRoot(suite, dom, suiteModules);
  if (!root) {
    throw new Error(`Could not find the ${dom} package for ${suite.name}`);
  }
  return suiteRunner(suite).ownCostDirs(root);
}

// The environment package a run of the suite loads for the DOM.
function domLibraryRoot(
  suite: Suite,
  dom: DomEnvironment,
  suiteModules: string | undefined
): string | undefined {
  const runner = suiteRunner(suite);
  let root: string | undefined;
  switch (dom) {
    case "native-dom":
      // @native-dom/vitest (or jest-environment), the runtime and native-core,
      // as the suite installs them.
      root = suiteModules ? join(suiteModules, "@native-dom", runner.nativeDomPackage) : undefined;
      break;
    case "happy-dom":
      root = runner.happyDomRoot(suite);
      break;
    case "turbo-dom":
      root = turboDomPackage();
      break;
    case "jsdom":
      root = runner.jsdomRoot(suite.cwd);
      break;
  }
  return root;
}

const domLibraries: Partial<Record<DomEnvironment, string>> = {
  "native-dom": "@native-dom/runtime",
  "happy-dom": "happy-dom",
  jsdom: "jsdom"
};

/**
 * The version of the DOM library a run loads, found from the environment package the same way
 * the run resolves it: happy-dom and jsdom can come from the monitor or from the suite.
 */
export function domVersion(
  suite: Suite,
  dom: DomEnvironment,
  suiteModules: string | undefined
): string | undefined {
  const name = domLibraries[dom];
  if (!name) return undefined;
  try {
    // The suite's links can be symlinks into pnpm's store, where the library sits beside them.
    const found = domLibraryRoot(suite, dom, suiteModules);
    if (!found) return undefined;
    const root = realpathSync(found);
    const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      name?: string;
      version?: string;
    };
    const library = own.name === name ? root : findPackage(root, name);
    const { version } = (
      library === root ? own : JSON.parse(readFileSync(join(library!, "package.json"), "utf8"))
    ) as { version?: string };
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

// A suite's config can set an environment that --environment does not
// override, so check from the setup profiles which DOM the run really used.
function environmentCheck(
  suite: Suite,
  dom: DomEnvironment,
  exitCode: number | null,
  nativeDomSetups: number
): Pick<RunResult, "environmentError"> {
  if (dom !== "native-dom" && nativeDomSetups > 0) {
    return {
      environmentError: `${nativeDomSetups} test files set up native-dom in a ${dom} run; the suite's config overrides --environment`
    };
  }
  if (
    dom === "native-dom" &&
    nativeDomSetups === 0 &&
    exitCode === 0 &&
    !suite.withoutDom &&
    suiteRunner(suite).printsSetupProfiles
  ) {
    return {
      environmentError:
        "no test file set up native-dom in a native-dom run; the suite's config overrides --environment"
    };
  }
  return {};
}

// Whether an entry scoped to environments applies to this run of the suite.
// It does when the run includes one of them, and then in every environment of
// the run, so a timed comparison still runs the same tests everywhere. A run
// without them, such as the default native-dom-only run that checks
// correctness, runs the tests another environment fails.
export function appliesToRun(suite: Suite, doms: DomEnvironment[] | undefined): boolean {
  const scope = options.knownFailureDoms ?? options.domEnvironments;
  return !doms || scope.some((dom) => doms.includes(dom) && suite.commands[dom]);
}

export function applicableExcludedFiles(suite: Suite): ExcludedFile[] {
  return (suite.excludedFiles ?? []).filter((file) => appliesToRun(suite, file.doms));
}

// The known failures for this run's binding and environments: entries scoped
// to binding features apply only when native-dom runs with a binding that has
// them all, entries scoped to absent features only when it lacks one, and entries scoped to environments as appliesToRun says.
export function applicableKnownFailures(suite: Suite): KnownFailure[] {
  const features = new Set(effectiveFeatures(nativeBinding));
  return [
    ...(suite.knownFailures ?? []).filter(
      (failure) =>
        (failure.bindingFeatures ?? []).every((feature) => features.has(feature)) &&
        !(
          failure.withoutBindingFeatures?.length &&
          failure.withoutBindingFeatures.every((feature) => features.has(feature))
        ) &&
        appliesToRun(suite, failure.doms)
    ),
    ...skippedTests(suite)
  ];
}

/**
 * What a run leaves out, in every environment, so a report can say how much of the suite it
 * covers. Counts are entries: a pattern entry can cover more than one test.
 */
export interface Exclusions {
  /** Test files excluded by glob. */
  excludedFiles: number;
  /** Known failures skipped by name that fail on native-dom (entries with no environments). */
  nativeDom: number;
  /** Known failures skipped by name because another environment fails them. */
  byDom: Record<string, number>;
  /** Tests listed in --skip-tests for this run only. */
  skipList: number;
  /** Known failures that still run, with their failures accepted. */
  runInPlace: number;
}

export function exclusionCounts(suite: Suite): Exclusions {
  const listed = skippedTests(suite).length;
  const all = applicableKnownFailures(suite);
  const knownFailures = all.slice(0, all.length - listed);
  const byDom: Record<string, number> = {};
  let nativeDom = 0;
  let runInPlace = 0;
  for (const failure of knownFailures) {
    if (failure.runInPlace) runInPlace++;
    else if (!failure.doms) nativeDom++;
    else {
      const key = failure.doms.join(",");
      byDom[key] = (byDom[key] ?? 0) + 1;
    }
  }
  return {
    excludedFiles: applicableExcludedFiles(suite).length,
    nativeDom,
    byDom,
    skipList: listed,
    runInPlace
  };
}

// --skip-tests=<file>: a JSON object of suite name -> full test names to skip
// in every environment for this run only, so a comparison with a DOM that fails
// tests the suite's known failures don't list still runs the same tests.
let skipTestsFile: Record<string, string[]> | undefined;

export function skippedTests(suite: Suite): KnownFailure[] {
  if (!options.skipTests) {
    return [];
  }
  skipTestsFile ??= JSON.parse(readFileSync(options.skipTests, "utf8")) as Record<string, string[]>;
  const names = skipTestsFile[suite.name];
  return (names ?? []).map((test) => ({ test, reason: `listed in ${options.skipTests}` }));
}

// Skips the known failures by name with a negative lookahead on the full test
// name, so the rest of their files still runs.
function knownFailureArgs(suite: Suite): string[] {
  const knownFailures = applicableKnownFailures(suite);
  if (knownFailures.length === 0) {
    return [];
  }
  const separator = suiteRunner(suite).nameSeparator;
  const names = knownFailures
    .filter((failure) => !failure.runInPlace)
    .map((failure) =>
      failure.pattern
        ? failure.test.split(" > ").join(separator)
        : failure.test
            .split(" > ")
            .join(separator)
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    );
  if (names.length === 0) {
    return [];
  }
  return ["--testNamePattern", `^(?!(?:${names.join("|")})$)`];
}

// Whether a failed run failed only in known failures that run in place.
function onlyAcceptedFailures(
  result: Pick<RunResult, "failedTests" | "acceptedFailures">
): boolean {
  return result.failedTests.length === 0 && result.acceptedFailures.length > 0;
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

// Absolute phase sums from realworld-phase-reporter.ts. They replace the
// Duration line's phases, which Vitest 5 prints only as percentages.
function parseVitestPhases(output: string): Partial<RunResult> {
  const json = /\[native-dom:vitest-phases\]\s+(\{.*\})/.exec(output)?.[1];
  if (!json) {
    return {};
  }
  try {
    const phases = JSON.parse(json) as Partial<Record<string, number>>;
    const values: Partial<RunResult> = {};
    for (const metric of [
      "transformMs",
      "setupMs",
      "importMs",
      "testsMs",
      "environmentMs"
    ] as const) {
      const value = phases[metric];
      if (typeof value === "number") {
        values[metric] = value;
      }
    }
    return values;
  } catch {
    return {};
  }
}

// The JSON objects printed after `[native-dom:<tag>]`, one per line.
function parseTaggedJson<T>(output: string, tag: string): T[] {
  const pattern = new RegExp(`\\[native-dom:${tag}\\]\\s+(\\{.*\\})`);
  const values: T[] = [];
  for (const line of output.split(/\r?\n/)) {
    const json = line.match(pattern)?.[1];
    if (!json) {
      continue;
    }
    try {
      values.push(JSON.parse(json) as T);
    } catch {
      // Keep benchmark parsing resilient to partial worker output.
    }
  }
  return values;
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

function summarizeRuntimeProfiles(profiles: RuntimeProfile[]): Partial<RunResult> {
  if (profiles.length === 0) {
    return {};
  }

  const nativeCalls: Record<string, number> = {};
  const operations: Record<string, number> = {};
  const wrapperKinds: Record<string, number> = {};
  let wrappersCreated = 0;
  let wrapperCacheHits = 0;
  let wrapperDocumentHits = 0;

  for (const profile of profiles) {
    mergeCounters(nativeCalls, profile.nativeCalls);
    mergeCounters(operations, profile.operations);
    mergeCounters(wrapperKinds, profile.wrappers?.byKind);
    wrappersCreated += profile.wrappers?.created ?? 0;
    wrapperCacheHits += profile.wrappers?.cacheHits ?? 0;
    wrapperDocumentHits += profile.wrappers?.documentHits ?? 0;
  }

  return {
    runtimeProfileCount: profiles.length,
    runtimeNativeCalls: sortedCounters(nativeCalls),
    runtimeOperations: sortedCounters(operations),
    runtimeWrappersCreated: wrappersCreated,
    runtimeWrapperCacheHits: wrapperCacheHits,
    runtimeWrapperDocumentHits: wrapperDocumentHits,
    runtimeWrapperKinds: sortedCounters(wrapperKinds)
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

function isTimingMetric(
  metric: keyof RunResult
): metric is keyof Pick<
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

export function tail(output: string, lines: number): string {
  return output.split(/\r?\n/).slice(-lines).join("\n");
}
