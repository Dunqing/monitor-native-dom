// What bench:real does differently for Vitest and Jest suites, as one record per
// runner, so callers look the runner up once instead of branching on its name.

import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { isJestPackage, packageClosure } from "./realworld-own-cost.js";
import { findPackage, happyDomJestSuiteModules, projectRoot } from "./realworld-native-dom.js";
import { failedJestTests, failedVitestTests } from "./realworld-output.js";
import { type ExcludedFile, type Suite, happyDomVitestEnvironment } from "./realworld-suites.js";

export type RunnerName = NonNullable<Suite["runner"]>;

/** The argument groups runSuite composes into a runner's command line. */
export interface RunnerArgParts {
  /** The suite's configured command after the executable. */
  configured: string[];
  /** --testNamePattern skipping the known failures, or nothing. */
  knownFailures: string[];
  excludedFiles: ExcludedFile[];
  /** --runner-arg values. */
  runnerArgs: string[];
  shard: string[];
  /** Arguments from the caller, such as runProfiledSuite's --shard. */
  extra: string[];
}

export interface Runner {
  name: RunnerName;
  /** Joins describe blocks and the test title in the name --testNamePattern matches. */
  nameSeparator: string;
  /** The flags that leave these files out of the run. */
  excludeArgs(files: ExcludedFile[]): string[];
  /** The flags that add bench:real's own reporter. */
  reporterArgs: string[];
  /** The failing tests the runner's output names, as "file > test" lines. */
  failedTests(output: string): string[];
  /** The suite's package whose resolution the native-dom install links into. */
  linkedPackage: string;
  /** Whether happy-dom runs need the harness's @happy-dom/jest-environment linked. */
  linksHappyDomJest: boolean;
  /** The @native-dom package a native-dom run's environment loads. */
  nativeDomPackage: string;
  /**
   * Whether native-dom runs print setup profiles, which tell which DOM a run used.
   * Jest commands name the environment with --testEnvironment, which a config can't
   * override.
   */
  printsSetupProfiles: boolean;
  /**
   * Whether --own-cost profiles the run's workers with --cpu-prof. Otherwise it uses the
   * rotating in-process profiler, whose runs --jest-shards can split.
   */
  cpuProfFlag: boolean;
  /** Whether the runner reports environment time; otherwise the CPU profile measures it. */
  reportsEnvironmentTime: boolean;
  /** The module cache flag that keeps one install's cache apart from another's. */
  moduleCacheArg(install: string, suite: string): string;
  /** The package a jsdom run's environment loads jsdom from, or jsdom itself. */
  jsdomRoot(cwd: string): string | undefined;
  /** The package a happy-dom run's environment loads. */
  happyDomRoot(suite: Suite): string | undefined;
  /**
   * The package directories whose frames count as the DOM library's in an --own-cost
   * profile, from the library's root, and those that count as environment time.
   */
  ownCostDirs(root: string): { dirs: string[]; environmentDirs: string[] };
  /** The runner's command line for one run. */
  args(suite: Suite, dom: string, parts: RunnerArgParts): string[];
}

const phaseReporter = join(projectRoot, "packages", "bench", "src", "realworld-phase-reporter.ts");

const vitest: Runner = {
  name: "vitest",
  nameSeparator: " > ",
  excludeArgs: (files) => files.flatMap((file) => ["--exclude", file.glob]),
  reporterArgs: [`--reporter=${phaseReporter}`],
  failedTests: failedVitestTests,
  linkedPackage: "vitest",
  linksHappyDomJest: false,
  nativeDomPackage: "vitest",
  printsSetupProfiles: true,
  cpuProfFlag: true,
  reportsEnvironmentTime: true,
  moduleCacheArg: (install, suite) => `--fsModuleCachePath=${join(install, "fs-cache", suite)}`,
  jsdomRoot(cwd) {
    // Vitest's jsdom environment imports the jsdom its own package resolves.
    const vitest = findPackage(cwd, "vitest");
    return (vitest && findPackage(vitest, "jsdom")) ?? findPackage(cwd, "jsdom");
  },
  happyDomRoot(suite) {
    const vitest = suite.ownHappyDom ? findPackage(suite.cwd, "vitest") : undefined;
    return vitest
      ? (findPackage(vitest, "happy-dom") ?? findPackage(suite.cwd, "happy-dom"))
      : findPackage(dirname(happyDomVitestEnvironment), "happy-dom");
  },
  ownCostDirs: (root) => ({ dirs: packageClosure([root]), environmentDirs: [] }),
  args(suite, dom, parts) {
    // Known failures, excluded files and the phase reporter are Vitest flags; a command
    // that runs something else would drop them silently.
    if (!parts.configured.includes("vitest")) {
      throw new Error(
        `Suite ${suite.name}'s ${dom} command doesn't run vitest, so its known failures, excluded files and the phase reporter can't apply; name vitest in the command or set runner`
      );
    }
    return [
      ...parts.configured,
      ...parts.knownFailures,
      ...this.excludeArgs(parts.excludedFiles),
      ...parts.runnerArgs,
      ...parts.shard,
      ...parts.extra,
      ...this.reporterArgs
    ];
  }
};

const jest: Runner = {
  name: "jest",
  // Jest matches --testNamePattern against the describe blocks and test title joined by
  // spaces.
  nameSeparator: " ",
  // Jest's excludedFiles globs are path regexps. The flag replaces the config's ignore
  // patterns, so node_modules is ignored again.
  excludeArgs: (files) =>
    files.length
      ? ["/node_modules/", ...files.map((file) => file.glob)].flatMap((pattern) => [
          "--testPathIgnorePatterns",
          pattern
        ])
      : [],
  reporterArgs: [],
  failedTests: failedJestTests,
  linkedPackage: "jest-environment-node",
  linksHappyDomJest: true,
  nativeDomPackage: "jest-environment",
  printsSetupProfiles: false,
  cpuProfFlag: false,
  reportsEnvironmentTime: false,
  moduleCacheArg: (install, suite) => `--cacheDirectory=${join(install, "jest-cache", suite)}`,
  jsdomRoot: (cwd) => findPackage(cwd, "jest-environment-jsdom"),
  happyDomRoot: (suite) =>
    join(happyDomJestSuiteModules(suite.name), "@happy-dom", "jest-environment"),
  // The environment package's lifecycle counts as environment time, and the closure stops
  // at Jest's own packages (jest-environment-node, jest-mock, jest-util, ...).
  ownCostDirs: (root) => ({
    dirs: packageClosure([root], isJestPackage),
    environmentDirs: [realpathSync(root)]
  }),
  // The exclusions go last: --testPathIgnorePatterns takes every value after it.
  args: (_suite, _dom, parts) => [
    ...parts.configured,
    ...parts.knownFailures,
    ...parts.runnerArgs,
    ...parts.shard,
    ...parts.extra,
    ...jest.excludeArgs(parts.excludedFiles)
  ]
};

export const runners: Record<RunnerName, Runner> = { vitest, jest };

export function suiteRunner(suite: Pick<Suite, "runner">): Runner {
  return runners[suite.runner ?? "vitest"];
}
