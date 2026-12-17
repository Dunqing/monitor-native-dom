// bench:real: runs the selected real-world suites in each DOM environment and reports
// timings. See docs/harness.md; the modules are realworld-suites (catalog),
// realworld-options, realworld-install-check, realworld-runner and realworld-report.

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { failureCount, failuresOf, runOutcome } from "./benchmark-failures.js";
import { threadEnv } from "./realworld-env.js";
import { pssIntervalMs } from "./realworld-memory.js";
import { join } from "node:path";
import { analyzeOwnCost } from "./realworld-own-cost.js";
import {
  linkHappyDomJestForSuite,
  linkNativeDomForSuite,
  projectRoot
} from "./realworld-native-dom.js";
import { readRealworldRepos, suiteCheckout } from "./realworld-repos.js";
import { suiteRunner } from "./realworld-runners.js";
import { type DomEnvironment } from "./realworld-suites.js";
import { layoutEnabled, options, selectSuites } from "./realworld-options.js";
import {
  debugBindingWarning,
  loadNativeBinding,
  nativeBinding
} from "./realworld-install-check.js";
import {
  type Exclusions,
  type RunResult,
  applicableExcludedFiles,
  applicableKnownFailures,
  checkRun,
  copySuiteConfigs,
  domLibraryDirs,
  exclusionCounts,
  runProfiledSuite,
  runSuite
} from "./realworld-runner.js";
import {
  type OwnCostRun,
  formatOwnCostRun,
  ownCostSkipReason,
  formatRun,
  printComparison,
  printOwnCost,
  printRuntimeHotPaths,
  printSuiteCatalog,
  printSummary,
  summarizeOwnCost,
  summarizeSuites
} from "./realworld-report.js";

if (options.list) {
  printSuiteCatalog();
  process.exit(0);
}
const selectedSuites = selectSuites(options.suiteNames);
if (
  options.domEnvironments.includes("native-dom") ||
  options.knownFailureDoms?.includes("native-dom")
) {
  loadNativeBinding(options.allowDebugBinding, layoutEnabled());
}
if (options.layout && !nativeBinding?.features.includes("layout")) {
  console.error(
    nativeBinding
      ? "--layout needs a binding built with the layout feature; this one has none."
      : "--layout applies to native-dom runs; add native-dom to --dom."
  );
  process.exit(1);
}
const results: RunResult[] = [];
const ownCostRuns: OwnCostRun[] = [];
const realworldRepos = readRealworldRepos();
const checkouts: Record<string, ReturnType<typeof suiteCheckout>> = {};
const exclusions: Record<string, Exclusions> = {};
// A run of one DOM checks correctness and stops at the first failure. A run of
// several compares them: a DOM that fails drops out of the rest of its suite's
// timed runs, and the other DOMs and the later suites still run, so one DOM's
// failures don't cost the others' timings. It still gets its profiled runs
// when it failed only on tests (see ownCostSkipReason). The exit code fails
// either way, and the report marks the failing DOM's summaries (`failing`).
const keepGoing = options.domEnvironments.length > 1;

for (const suite of selectedSuites) {
  if (!existsSync(suite.cwd)) {
    console.warn(
      `skip ${suite.name}: missing ${suite.cwd}; set it up with \`pnpm bench:real:setup\``
    );
    continue;
  }
  const checkout = suiteCheckout(suite.cwd, realworldRepos);
  if (checkout) {
    checkouts[suite.name] = checkout;
    if (!checkout.pinned) {
      console.warn(
        `${suite.name}: ${checkout.dir} is at ${checkout.commit ?? "an unknown commit"}, not the commit benchmarks/realworld-repos.json pins`
      );
    }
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
  copySuiteConfigs(suite);
  const runner = suiteRunner(suite);
  const suiteModules = doms.includes("native-dom")
    ? linkNativeDomForSuite(
        options.env.ND_COMPARE_POOL === "realm" ? `realm-${suite.name}` : suite.name,
        suite.cwd,
        runner.linkedPackage
      )
    : undefined;
  if (runner.linksHappyDomJest && doms.includes("happy-dom")) {
    linkHappyDomJestForSuite(suite.name, suite.cwd);
  }
  for (const file of applicableExcludedFiles(suite)) {
    console.log(`  excluded in every environment: ${file.glob} (${file.reason})`);
  }
  const knownFailures = applicableKnownFailures(suite);
  const runInPlace = knownFailures.filter((failure) => failure.runInPlace).length;
  const skipped = knownFailures.length - runInPlace;
  if (skipped) console.log(`  ${skipped} known failure entries skipped in every environment`);
  if (runInPlace) console.log(`  ${runInPlace} known failure entries run in place`);
  exclusions[suite.name] = exclusionCounts(suite);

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
    for (const dom of rotated(doms, round)) {
      schedule.push({ dom, index: round + 1, warmup: false });
    }
  }

  const failedDoms = new Set<DomEnvironment>();
  // The DOMs that get no (more) profiled runs, and why.
  const unprofiled = new Map<DomEnvironment, string>();
  const dropOut = (dom: DomEnvironment, skipOwnCost: string | undefined) => {
    const first = !failedDoms.has(dom);
    failedDoms.add(dom);
    if (skipOwnCost && !unprofiled.has(dom)) {
      unprofiled.set(dom, skipOwnCost);
    }
    const others = doms.filter((other) => !failedDoms.has(other));
    if (keepGoing && first && others.length > 0) {
      const ownCost = !options.ownCost
        ? ""
        : skipOwnCost
          ? `, with no profiled run (${skipOwnCost})`
          : "; it still gets its profiled runs, marked failed";
      console.error(
        `${suite.name} [${dom}] failed; it drops out of this suite's timed runs${ownCost}, and ${others.join(", ")} keep running`
      );
    }
  };
  for (const step of schedule) {
    if (failedDoms.has(step.dom)) {
      continue;
    }
    const result = runSuite(suite, step.dom, step.index, suiteModules);
    const passed = checkRun(suite, result, step.warmup ? "warmup" : `run ${result.index}`);
    // A failing measured run is reported too, so the JSON has its test counts
    // and failing tests; the exit code still fails the whole run.
    if (!step.warmup) {
      results.push(result);
    }
    if (!passed) {
      if (!keepGoing) {
        break;
      }
      dropOut(step.dom, ownCostSkipReason(result));
    }
  }

  // The profiled runs come after the timed ones, so the profiler's overhead
  // stays out of the wall times, and alternate between environments the same
  // way. In a comparison, a DOM that failed its timed runs only on tests still
  // gets them, marked failed; one that crashed, timed out or ran the wrong
  // environment doesn't, and neither does one whose profiled run failed.
  for (
    let round = 0;
    options.ownCost && (keepGoing || !process.exitCode) && round < options.ownCostRuns;
    round++
  ) {
    for (const dom of rotated(doms, round)) {
      if (!keepGoing && process.exitCode) {
        break;
      }
      if (unprofiled.has(dom)) {
        continue;
      }
      // Its timed runs failed: the profiled run counts the same failing tests,
      // and is marked failed.
      const failedTimed = failedDoms.has(dom);
      const directory = join(
        projectRoot,
        "tmp",
        "realworld",
        "cpu-prof",
        `${suite.name}-${dom}-${round + 1}`
      );
      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true });
      const result = runProfiledSuite(suite, dom, round + 1, suiteModules, directory);
      // The timed runs establish which tests pass. Tests that fail only under the
      // profiler (Mattermost's timing-sensitive ones) leave the profiles intact, so the
      // run still counts and the next environment still runs, as does one whose unhandled
      // errors stay within the benchmark's allowance (benchmark-failures.ts); a run that
      // fails in any other way fails the pass. Its profiles are still analyzed where readable, and
      // kept.
      const profiledFailures =
        result.exitCode !== 0 && !result.environmentError ? failuresOf(result) : [];
      let failed = false;
      // A timed-out test distorts the profile as in a timed run.
      if (failedTimed && ownCostSkipReason(result)) {
        checkRun(suite, result, `profiled run ${round + 1}`);
        failed = true;
      } else if (
        profiledFailures.length > 0 &&
        (!result.unhandledErrors || runOutcome(result) === "tolerated")
      ) {
        console.warn(
          failedTimed
            ? `[${dom}] profiled run ${round + 1}: ${profiledFailures.length} test(s) failed, as its timed runs did; the run is marked failed:`
            : `[${dom}] profiled run ${round + 1}: ${profiledFailures.length} test(s) failed under the profiler; the run still counts:`
        );
        for (const test of profiledFailures) {
          console.warn(`  ${test}`);
        }
        if (result.acceptedFailures.length > 0) {
          console.log(
            `  ${result.acceptedFailures.length} accepted known failures: ${result.acceptedFailures.join(", ")}`
          );
        }
        console.log(`[${dom}] ${formatRun(`profiled run ${round + 1}`, result)}`);
      } else if (!checkRun(suite, result, `profiled run ${round + 1}`)) {
        failed = true;
      }
      const library = domLibraryDirs(suite, dom, suiteModules);
      const profile = analyzeOwnCost(directory, library.dirs, library.environmentDirs);
      if (profile.workerProfiles === 0) {
        console.error(`${suite.name} [${dom}]: the profiled run wrote no worker CPU profile`);
        failed = true;
      }
      // A lost or unreadable worker profile would leave that worker's DOM
      // time out of own cost, so the run fails; the runs before it are still
      // reported.
      if (profile.missingWorkerProfiles > 0) {
        console.error(
          `${suite.name} [${dom}]: ${profile.missingWorkerProfiles} Vitest worker(s) wrote no CPU profile`
        );
        failed = true;
      }
      if (profile.unreadableWorkerProfiles > 0) {
        console.error(
          `${suite.name} [${dom}]: ${profile.unreadableWorkerProfiles} worker CPU profile(s) could not be read: ${profile.unreadableProfiles.join(", ")}`
        );
        failed = true;
      }
      // Other processes' profiles (Vitest's main process) don't count toward
      // own cost; the run's JSON lists them.
      if (profile.unreadableProfiles.length > profile.unreadableWorkerProfiles) {
        console.warn(
          `${suite.name} [${dom}]: skipped unreadable non-worker CPU profile(s): ${profile.unreadableProfiles.join(", ")}`
        );
      }
      if (failed) {
        process.exitCode = 1;
      }
      // A failed run's profiles are reported where any worker's was readable,
      // marked `failed`, so own cost marks the DOM as failing.
      if (profile.workerProfiles > 0) {
        ownCostRuns.push({
          suite: suite.name,
          workload: result.workload,
          dom,
          index: round + 1,
          wallMs: result.wallMs,
          ...(profiledFailures.length > 0
            ? { failedTests: profiledFailures, failureCount: failureCount(result) }
            : {}),
          ...(result.timeouts ? { timeouts: result.timeouts } : {}),
          ...(result.acceptedFailures.length > 0
            ? { acceptedFailures: result.acceptedFailures }
            : {}),
          // Jest reports no environment time; the profile measures it.
          environmentMs: runner.reportsEnvironmentTime
            ? result.environmentMs
            : profile.environmentCpuMs,
          ...profile,
          ...(failed || failedTimed ? { failed: true } : {})
        });
        console.log(`[${dom}] ${formatOwnCostRun(profile)}`);
      }
      if (failed) {
        console.error(`  profiles kept in ${directory}`);
        if (!keepGoing) {
          break;
        }
        failedDoms.add(dom);
        unprofiled.set(dom, "its profiled run failed");
        console.error(
          `${suite.name} [${dom}]: its profiled run failed; it gets no more profiled runs`
        );
        continue;
      }
      if (options.saveProfiles && round === 0) {
        // The first passing profiled run per DOM, for flamegraphs. Later runs add nothing new
        // to look at and would multiply the artifact's size.
        const saved = join(options.saveProfiles, `${suite.name}-${dom}`);
        rmSync(saved, { recursive: true, force: true });
        mkdirSync(options.saveProfiles, { recursive: true });
        cpSync(directory, saved, { recursive: true });
        console.log(`  profiles saved to ${saved}`);
      }
      if (options.keepProfiles) {
        console.log(`  profiles kept in ${directory}`);
      } else {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  }

  if (process.exitCode && !keepGoing) {
    break;
  }
}

if (results.length > 0 || (options.json && options.ownCost && options.runs === 0)) {
  if (options.json) {
    const report = JSON.stringify(
      {
        nativeBinding,
        checkouts,
        exclusions,
        ...(options.runnerArgs.length > 0 ? { runnerArgs: options.runnerArgs } : {}),
        ...(options.shard ? { shard: options.shard } : {}),
        threadEnv: threadEnv(options.env),
        pssIntervalMs,
        results,
        summaries: summarizeSuites(results),
        ...(options.ownCost
          ? { ownCost: { runs: ownCostRuns, suites: summarizeOwnCost(results, ownCostRuns) } }
          : {})
      },
      null,
      2
    );
    if (options.jsonFile) {
      writeFileSync(options.jsonFile, `${report}\n`);
      console.log(`JSON report written to ${options.jsonFile}`);
    } else {
      console.log(report);
    }
  } else {
    printSummary(results);
    printComparison(results);
    printRuntimeHotPaths(results);
    if (options.ownCost) {
      printOwnCost(summarizeOwnCost(results, ownCostRuns));
    }
  }
}
if (nativeBinding?.profile === "debug") {
  console.error(debugBindingWarning(nativeBinding));
}

// The environments in this round's order: each round starts one later.
function rotated<T>(items: T[], round: number): T[] {
  const start = round % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}
