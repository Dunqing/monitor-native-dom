import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  bindingDiffersFrom,
  installedRuntime,
  linkNativeDomForSuite,
  nativeDomInstallRoot,
  nativeDomVitestEnvironment,
  nativeDomVitestLegacyEnvironment,
  projectRoot,
  realworldRoot,
  staleInstalledFiles,
  suiteInstallPath
} from "./realworld-native-dom.js";

type Ecosystem = "react" | "vue" | "solid" | "svelte" | "lit" | "non-ui";
type SuiteTier = "default" | "extended";
type DomEnvironment = "native-dom" | "happy-dom" | "jsdom";

const domEnvironments: DomEnvironment[] = ["native-dom", "happy-dom", "jsdom"];

interface Suite {
  name: string;
  ecosystem: Ecosystem;
  tier: SuiteTier;
  cwd: string;
  commands: Partial<Record<DomEnvironment, string[]>>;
  env?: Partial<Record<DomEnvironment, Record<string, string>>>;
  /**
   * Tests that fail in at least one environment for a known reason. They are
   * skipped in every environment, so all environments run the same workload,
   * and are matched by full name, so new failures elsewhere still stop the run.
   */
  knownFailures?: KnownFailure[];
  /** Set for suites that never load a DOM, so native-dom runs set up nothing. */
  withoutDom?: boolean;
  description: string;
}

interface KnownFailure {
  /** Full Vitest test name: describe blocks and test title joined by spaces. */
  test: string;
  reason: string;
}

interface NativeBinding {
  path: string;
  bytes: number;
  profile: "release" | "debug";
}

interface RunResult {
  suite: string;
  dom: DomEnvironment;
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
  runtimeProfileCount?: number;
  runtimeNativeCalls?: Record<string, number>;
  runtimeOperations?: Record<string, number>;
  runtimeWrappersCreated?: number;
  runtimeWrapperCacheHits?: number;
  runtimeWrapperDocumentHits?: number;
  runtimeWrapperKinds?: Record<string, number>;
  environmentError?: string;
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

interface RuntimeProfile {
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

interface Summary {
  count: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

const defaultRoot = realworldRoot;
const happyDomVitestEnvironment = join(
  projectRoot,
  "packages",
  "bench",
  "src",
  "happy-dom-vitest-environment.ts"
);
// Debug bindings are over 20 MB and release ones about 2.5 MB; see checkNativeBinding.
const debugBindingMinBytes = 10 * 1024 * 1024;
const phaseReporter = join(projectRoot, "packages", "bench", "src", "realworld-phase-reporter.ts");

const suites: Suite[] = [
  {
    name: "chakra-react",
    ecosystem: "react",
    tier: "default",
    cwd: join(defaultRoot, "chakra-ui"),
    description: "Chakra UI React component tests with the native-dom Vitest environment.",
    env: {
      "native-dom": {
        NATIVE_DOM_VITEST_DISABLE_MATCH_MEDIA: "1"
      },
      "happy-dom": {
        NATIVE_DOM_HAPPY_DISABLE_MATCH_MEDIA: "1"
      }
    },
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "packages/react/__tests__",
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--environment",
        happyDomVitestEnvironment,
        "packages/react/__tests__",
        "--reporter=dot"
      ]
    }
  },
  {
    name: "tanstack-react-query",
    ecosystem: "react",
    tier: "default",
    cwd: join(defaultRoot, "tanstack-query", "packages", "react-query"),
    description: "TanStack Query React adapter tests with the native-dom Vitest environment.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--environment",
        happyDomVitestEnvironment,
        "--reporter=dot"
      ]
    }
  },
  {
    name: "tanstack-solid-query",
    ecosystem: "solid",
    tier: "default",
    cwd: join(defaultRoot, "tanstack-query", "packages", "solid-query"),
    description: "TanStack Query Solid adapter tests with the native-dom Vitest environment.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--environment",
        happyDomVitestEnvironment,
        "--reporter=dot"
      ]
    }
  },
  {
    name: "nuxt-ui",
    ecosystem: "vue",
    tier: "default",
    cwd: join(defaultRoot, "nuxt-ui"),
    description: "Nuxt UI Vue component/composable tests with the native-dom Vitest environment.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.native-dom.config.ts",
        "--environment",
        happyDomVitestEnvironment,
        "--reporter=dot"
      ]
    }
  },
  {
    name: "grid-layout-plus-vue",
    ecosystem: "vue",
    tier: "extended",
    cwd: join(defaultRoot, "grid-layout-plus"),
    description:
      "Vue grid-layout package tests, overriding its happy-dom environment to native-dom.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--environment",
        nativeDomVitestEnvironment,
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--environment",
        happyDomVitestEnvironment,
        "--reporter=dot"
      ]
    }
  },
  {
    name: "svelte-core-runtime-browser",
    ecosystem: "svelte",
    tier: "extended",
    cwd: join(defaultRoot, "svelte"),
    description: "Svelte runtime-browser tests under native-dom; broad but intentionally opt-in.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--environment",
        nativeDomVitestLegacyEnvironment,
        "packages/svelte/tests/runtime-browser/test.ts",
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--environment",
        happyDomVitestEnvironment,
        "packages/svelte/tests/runtime-browser/test.ts",
        "--reporter=dot"
      ]
    }
  },
  {
    name: "tanstack-lit-query",
    ecosystem: "lit",
    tier: "extended",
    cwd: join(defaultRoot, "tanstack-query", "packages", "lit-query"),
    description: "Lit/custom-elements adapter tests, overriding jsdom to native-dom.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.config.ts",
        "--environment",
        nativeDomVitestEnvironment,
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.config.ts",
        "--environment",
        happyDomVitestEnvironment,
        "--reporter=dot"
      ]
    }
  },
  {
    name: "tldraw-editor",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "tldraw", "packages", "editor"),
    description: "tldraw editor package tests, overriding its default jsdom environment.",
    knownFailures: [
      {
        test: "a failed close flush after close logs the error without disrupting the current page",
        reason: "spies on window.alert, which native-dom does not define"
      },
      {
        test: "a failed in-flight write after close logs the error without disrupting the current page",
        reason: "spies on window.alert, which native-dom does not define"
      },
      {
        test: "closing with no queued changes cancels a failed-write retry",
        reason: "spies on window.alert, which native-dom does not define"
      }
    ],
    commands: tldrawCommands([])
  },
  {
    name: "tldraw-ui",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "tldraw", "packages", "tldraw"),
    description: "tldraw UI tests (src/test/ui), overriding its default jsdom environment.",
    knownFailures: [
      {
        test: "hides Paste in the main menu when the browser cannot read the clipboard",
        reason:
          "expects navigator.clipboard.read to be undefined, as in jsdom; native-dom defines it"
      }
    ],
    // No happy-dom command: four test files fail to load because they assign
    // navigator.clipboard, which happy-dom defines with a getter only.
    commands: tldrawCommands(["src/test/ui"], ["native-dom", "jsdom"])
  },
  {
    name: "tanstack-query-core",
    ecosystem: "non-ui",
    tier: "extended",
    cwd: join(defaultRoot, "tanstack-query", "packages", "query-core"),
    description: "Framework-agnostic non-UI package tests, tracked as a control suite.",
    withoutDom: true,
    commands: {
      "native-dom": ["pnpm", "exec", "vitest", "run", "--reporter=dot"]
    }
  }
];

const options = parseArguments(process.argv.slice(2));
if (options.list) {
  printSuiteCatalog();
  process.exit(0);
}
const selectedSuites = selectSuites(options.suiteNames);
const nativeBinding = options.domEnvironments.includes("native-dom")
  ? checkNativeBinding(options.allowDebugBinding)
  : undefined;
const results: RunResult[] = [];

for (const suite of selectedSuites) {
  if (!existsSync(suite.cwd)) {
    console.warn(`skip ${suite.name}: missing ${suite.cwd}`);
    continue;
  }

  const doms = options.domEnvironments.filter((dom) => {
    if (!suite.commands[dom]) {
      console.warn(`skip ${suite.name} [${dom}]: no command configured`);
      return false;
    }
    return true;
  });
  if (doms.length === 0) {
    continue;
  }

  console.log(`\n${suite.name} [${doms.join(", ")}]`);
  const suiteModules = doms.includes("native-dom")
    ? linkNativeDomForSuite(suite.name, suite.cwd)
    : undefined;
  for (const failure of suite.knownFailures ?? []) {
    console.log(
      `  known failure, skipped in every environment: ${failure.test} (${failure.reason})`
    );
  }

  // Warmups run first for every environment. Measured runs then alternate
  // between environments, rotating the order each round, so drift in machine
  // load spreads across all of them instead of landing on one.
  const schedule: { dom: DomEnvironment; index: number; warmup: boolean }[] = [];
  for (let warmup = 0; warmup < options.warmupRuns; warmup++) {
    for (const dom of doms) {
      schedule.push({ dom, index: warmup - options.warmupRuns + 1, warmup: true });
    }
  }
  for (let round = 0; round < options.runs; round++) {
    for (let offset = 0; offset < doms.length; offset++) {
      const dom = doms[(round + offset) % doms.length];
      schedule.push({ dom, index: round + 1, warmup: false });
    }
  }

  for (const step of schedule) {
    const result = runSuite(suite, step.dom, step.index, suiteModules);
    const label = step.warmup ? "warmup" : `run ${result.index}`;
    console.log(`[${step.dom}] ${formatRun(label, result)}`);

    if (result.environmentError) {
      console.error(`${suite.name} [${step.dom}]: ${result.environmentError}`);
      process.exitCode = 1;
      break;
    }
    if (result.exitCode !== 0) {
      console.error(result.outputTail);
      process.exitCode = 1;
      break;
    }

    if (!step.warmup) {
      results.push(result);
    }
  }

  if (process.exitCode) {
    break;
  }
}

if (results.length > 0) {
  if (options.json) {
    console.log(
      JSON.stringify({ nativeBinding, results, summaries: summarizeSuites(results) }, null, 2)
    );
  } else {
    printSummary(results);
    printComparison(results);
    printRuntimeHotPaths(results);
  }
}
if (nativeBinding?.profile === "debug") {
  console.error(debugBindingWarning(nativeBinding));
}

// The harness times native-dom installed from packed packages, as users get
// it (see realworld-install.ts), so first check that the install matches the
// workspace build.
//
// It then checks the binding that the installed @native-dom/runtime loads. A
// debug build is roughly 10x larger than a release one (over 20 MB against
// about 2.5 MB) and can be 30% slower on real suites, which is enough to
// reverse a comparison, so timings with it are refused unless explicitly
// allowed. The size is a proxy for the build profile: napi-rs bindings do
// not report it, and a release build with debug info would be misread.
function checkNativeBinding(allowDebug: boolean): NativeBinding {
  const stale = staleInstalledFiles();
  const path = stale.length === 0 ? loadedBinding() : undefined;
  if (path && bindingDiffersFrom(path, isDebugBinding)) {
    stale.push(`${path} differs from the workspace release binding`);
  }
  if (stale.length > 0) {
    console.error(`The native-dom install in ${nativeDomInstallRoot} is stale:`);
    for (const problem of stale.slice(0, 5)) {
      console.error(`- ${problem}`);
    }
    console.error("Reinstall it with `pnpm --filter @native-dom/bench bench:real:install`.");
    process.exit(1);
  }
  if (!path) {
    throw new Error("Could not locate the native-dom binding loaded by @native-dom/runtime");
  }
  const bytes = statSync(path).size;
  const binding: NativeBinding = {
    path,
    bytes,
    profile: isDebugBinding(bytes) ? "debug" : "release"
  };
  if (binding.profile === "debug") {
    console.error(debugBindingWarning(binding));
    if (!allowDebug) {
      console.error(
        "Rebuild it with `pnpm --filter @native-dom/native-core build:native` and reinstall with `pnpm --filter @native-dom/bench bench:real:install`, or pass --allow-debug-binding to run anyway."
      );
      process.exit(1);
    }
  } else {
    console.log(`native-dom binding: ${path} (${formatBytes(bytes)}, release)`);
  }
  return binding;
}

// Loads @native-dom/native-core as the installed runtime does and returns the
// binding file it picked.
function loadedBinding(): string | undefined {
  const runtimeRequire = createRequire(join(installedRuntime, "package.json"));
  const before = new Set(Object.keys(runtimeRequire.cache));
  runtimeRequire("@native-dom/native-core");
  return Object.keys(runtimeRequire.cache).find(
    (file) => file.endsWith(".node") && !before.has(file)
  );
}

function isDebugBinding(bytes: number): boolean {
  return bytes > debugBindingMinBytes;
}

function debugBindingWarning(binding: NativeBinding): string {
  return [
    "",
    "!".repeat(72),
    `! native-dom binding is a DEBUG build (${formatBytes(binding.bytes)}): ${binding.path}`,
    "! Its timings are not comparable with happy-dom, jsdom, or the baselines.",
    "!".repeat(72)
  ].join("\n");
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function tldrawCommands(
  paths: string[],
  doms: DomEnvironment[] = domEnvironments
): Partial<Record<DomEnvironment, string[]>> {
  const command = (environment: string) => [
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--environment",
    environment,
    ...paths,
    "--reporter=dot"
  ];
  return Object.fromEntries(doms.map((dom) => [dom, command(environmentModule(dom))]));
}

function runSuite(
  suite: Suite,
  dom: DomEnvironment,
  index: number,
  suiteModules: string | undefined
): RunResult {
  // Native-dom paths point into the shared install; use the suite's copy.
  const localPath = (path: string) => (suiteModules ? suiteInstallPath(path, suiteModules) : path);
  const configuredCommand = suite.commands[dom];
  if (!configuredCommand) {
    throw new Error(`Suite ${suite.name} does not define a ${dom} command`);
  }
  const [command, ...configuredArgs] = configuredCommand.map(localPath);
  const args = configuredArgs.includes("vitest")
    ? [...configuredArgs, ...knownFailureArgs(suite), `--reporter=${phaseReporter}`]
    : configuredArgs;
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
      NATIVE_DOM_REALWORLD_ENVIRONMENT: localPath(environmentModule(dom)),
      ...(dom === "native-dom" && options.runtimeProfile ? { NATIVE_DOM_RUNTIME_STATS: "1" } : {}),
      ...suite.env?.[dom],
      ...options.env
    },
    maxBuffer: 128 * 1024 * 1024
  });
  const wallMs = performance.now() - start;
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const nativeDomProfile = summarizeNativeDomProfiles(parseNativeDomProfiles(output));
  const runtimeProfile = summarizeRuntimeProfiles(parseRuntimeProfiles(output));
  return {
    suite: suite.name,
    dom,
    index,
    exitCode: result.status,
    wallMs,
    ...parseVitestDuration(output),
    ...parseVitestPhases(output),
    ...nativeDomProfile,
    ...environmentCheck(suite, dom, result.status, nativeDomProfile.nativeDomSetupCount ?? 0),
    ...runtimeProfile,
    outputTail: tail(output, 80)
  };
}

function environmentModule(dom: DomEnvironment): string {
  switch (dom) {
    case "native-dom":
      return nativeDomVitestEnvironment;
    case "happy-dom":
      return happyDomVitestEnvironment;
    case "jsdom":
      // Vitest's built-in environment, using the suite's own jsdom.
      return "jsdom";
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
  if (dom === "native-dom" && nativeDomSetups === 0 && exitCode === 0 && !suite.withoutDom) {
    return {
      environmentError:
        "no test file set up native-dom in a native-dom run; the suite's config overrides --environment"
    };
  }
  return {};
}

// Skips the known failures by name with a negative lookahead on the full test
// name, so the rest of their files still runs.
function knownFailureArgs(suite: Suite): string[] {
  if (!suite.knownFailures?.length) {
    return [];
  }
  const names = suite.knownFailures.map((failure) =>
    failure.test.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  return ["--testNamePattern", `^(?!(?:${names.join("|")})$)`];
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

function parseRuntimeProfiles(output: string): RuntimeProfile[] {
  const profiles: RuntimeProfile[] = [];
  for (const line of output.split(/\r?\n/)) {
    const json = line.match(/\[native-dom:runtime-profile\]\s+(\{.*\})/)?.[1];
    if (!json) {
      continue;
    }
    try {
      profiles.push(JSON.parse(json) as RuntimeProfile);
    } catch {
      // Keep benchmark parsing resilient to partial worker output.
    }
  }
  return profiles;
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

function mergeCounters(target: Record<string, number>, source: Record<string, number> = {}): void {
  for (const [key, value] of Object.entries(source)) {
    target[key] = (target[key] ?? 0) + value;
  }
}

function sortedCounters(counters: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counters).sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0])
    )
  );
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

function selectSuites(names: string[]): Suite[] {
  const byName = new Set(names);
  const found = suites.filter((suite) => {
    if (byName.size > 0 && !byName.has(suite.name)) {
      return false;
    }
    if (
      byName.size === 0 &&
      options.ecosystems.length === 0 &&
      !options.includeExtended &&
      suite.tier !== "default"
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

function parseArguments(args: string[]): {
  runs: number;
  warmupRuns: number;
  suiteNames: string[];
  ecosystems: Ecosystem[];
  domEnvironments: DomEnvironment[];
  includeExtended: boolean;
  json: boolean;
  list: boolean;
  runtimeProfile: boolean;
  allowDebugBinding: boolean;
  env: Record<string, string>;
} {
  const parsed = {
    runs: 5,
    warmupRuns: 1,
    suiteNames: [] as string[],
    ecosystems: [] as Ecosystem[],
    domEnvironments: ["native-dom"] as DomEnvironment[],
    includeExtended: false,
    json: false,
    list: false,
    runtimeProfile: false,
    allowDebugBinding: false,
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
    if (arg === "--extended") {
      parsed.includeExtended = true;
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
      case "--ecosystem":
        parsed.ecosystems.push(...parseEcosystems(value));
        break;
      case "--dom":
        parsed.domEnvironments = parseDomEnvironments(value);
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

function parseDomEnvironments(value: string): DomEnvironment[] {
  const valid = new Set<DomEnvironment>(domEnvironments);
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
  const summaries: Record<string, Record<string, Summary>> = {};
  for (const [suite, suiteResults] of groupResults(results)) {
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
      "nativeDomHostCompatMs",
      "runtimeProfileCount",
      "runtimeWrappersCreated",
      "runtimeWrapperCacheHits",
      "runtimeWrapperDocumentHits"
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

function groupResults(results: RunResult[]): Map<string, RunResult[]> {
  const bySuite = new Map<string, RunResult[]>();
  for (const result of results) {
    const key = suiteLabel(result);
    const suiteResults = bySuite.get(key) ?? [];
    suiteResults.push(result);
    bySuite.set(key, suiteResults);
  }
  return bySuite;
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
  const rows = Object.entries(summaries).map(([label, summary]) => {
    const [suite, dom] = splitSuiteLabel(label);
    return [
      suite,
      dom,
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
      formatMs(summary.nativeDomHostCompatMs?.median),
      formatCount(summary.runtimeProfileCount?.median),
      formatCount(summary.runtimeWrappersCreated?.median)
    ];
  });

  printTable(
    [
      "suite",
      "dom",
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
      "nd host med",
      "rt profiles",
      "rt wrappers"
    ],
    rows
  );
}

function printRuntimeHotPaths(results: RunResult[]): void {
  const rows: string[][] = [];
  for (const [label, group] of groupResults(results)) {
    const [suite, dom] = splitSuiteLabel(label);
    const nativeCalls: Record<string, number> = {};
    const operations: Record<string, number> = {};
    const wrapperKinds: Record<string, number> = {};
    for (const result of group) {
      mergeCounters(nativeCalls, result.runtimeNativeCalls);
      mergeCounters(operations, result.runtimeOperations);
      mergeCounters(wrapperKinds, result.runtimeWrapperKinds);
    }
    if (Object.keys(nativeCalls).length > 0) {
      rows.push([suite, dom, "native", formatTopCounters(nativeCalls)]);
    }
    if (Object.keys(operations).length > 0) {
      rows.push([suite, dom, "operation", formatTopCounters(operations)]);
    }
    if (Object.keys(wrapperKinds).length > 0) {
      rows.push([suite, dom, "wrapper", formatTopCounters(wrapperKinds)]);
    }
  }

  if (rows.length > 0) {
    printTable(["suite", "dom", "kind", "top counters"], rows);
  }
}

function printComparison(results: RunResult[]): void {
  const bySuiteAndDom = new Map<string, Map<DomEnvironment, Summary>>();
  for (const [label, summary] of Object.entries(summarizeSuites(results))) {
    const [suite, dom] = splitSuiteLabel(label);
    const wall = summary.wallMs;
    if (!wall) {
      continue;
    }
    const byDom = bySuiteAndDom.get(suite) ?? new Map<DomEnvironment, Summary>();
    byDom.set(dom as DomEnvironment, wall);
    bySuiteAndDom.set(suite, byDom);
  }

  const rows: string[][] = [];
  for (const [suite, byDom] of bySuiteAndDom) {
    const native = byDom.get("native-dom");
    if (!native || byDom.size < 2) {
      continue;
    }
    const cells = (dom: DomEnvironment) => {
      const wall = byDom.get(dom);
      return wall
        ? [
            formatSpread(wall),
            dom === "native-dom" ? "" : `${(wall.median / native.median).toFixed(2)}x`
          ]
        : ["-", "-"];
    };
    const [nativeWall] = cells("native-dom");
    const [happyWall, happyRatio] = cells("happy-dom");
    const [jsdomWall, jsdomRatio] = cells("jsdom");
    rows.push([suite, nativeWall, happyWall, jsdomWall, happyRatio, jsdomRatio]);
  }

  if (rows.length > 0) {
    printTable(
      [
        "suite",
        "native wall (min-max)",
        "happy wall (min-max)",
        "jsdom wall (min-max)",
        "happy/native",
        "jsdom/native"
      ],
      rows
    );
  }
}

function formatSpread(summary: Summary): string {
  return `${formatMs(summary.median)} (${formatMs(summary.min)}-${formatMs(summary.max)})`;
}

function suiteLabel(result: RunResult): string {
  return `${result.suite}\0${result.dom}`;
}

function splitSuiteLabel(label: string): [string, DomEnvironment] {
  const [suite, dom] = label.split("\0");
  return [suite, dom as DomEnvironment];
}

function printSuiteCatalog(): void {
  printTable(
    ["suite", "ecosystem", "tier", "doms", "cwd", "description"],
    suites.map((suite) => [
      suite.name,
      suite.ecosystem,
      suite.tier,
      (Object.keys(suite.commands) as DomEnvironment[]).join(","),
      suite.cwd.replace(defaultRoot, "$NATIVE_DOM_REALWORLD_ROOT"),
      suite.description
    ])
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
    `ndPopulate=${formatMs(result.nativeDomPopulateGlobalMs)}`,
    `rtProfiles=${formatCount(result.runtimeProfileCount)}`,
    `rtWrappers=${formatCount(result.runtimeWrappersCreated)}`
  ].join(" ");
}

function formatTopCounters(counters: Record<string, number>, limit = 8): string {
  return Object.entries(counters)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, limit)
    .map(([name, count]) => `${name}=${count}`)
    .join(", ");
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
