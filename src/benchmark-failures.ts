// Which failing runs still measure the suite. A benchmark round times the whole suite, and a
// test or two failing (flaky ones, mostly) leaves that time as good as a clean run's: every
// test still ran, and the workload fingerprint counts a failed test as one that ran. Such a run
// is tolerated: it neither stops the benchmark nor fails the job, and its failures are recorded
// by name for the summary and the dashboard, to look into later. Correctness is the
// Compatibility workflow's job, which fails on any unexpected failure.
//
// A run is not tolerated, and fails as before, when it can't stand for the suite's time: it was
// killed or crashed, its environment failed, its counts are missing, it failed with nothing to
// show why, a whole test file failed (none of its tests ran), a test or hook timed out (each
// one adds its timeout to the wall time), or it had more failures than the allowance, every
// unhandled error counted.
import type { TestCounts } from "./realworld-output.js";

/** A timed run as both reports give it: realworld.ts's results or browser-mode.ts's runs. */
export interface FailingRun {
  exitCode?: number | null;
  tests?: TestCounts;
  failedTests?: string[];
  acceptedFailures?: string[];
  /** Absent only in reports from before browser runs recorded it: then nothing is tolerated. */
  unhandledErrors?: boolean;
  unhandledErrorOrigins?: string[];
  environmentError?: string;
  timeouts?: number;
  /**
   * A merged split suite's allowance: its parts' allowances summed, as each part's job judged
   * its own run (realworld-merge.ts).
   */
  failureAllowance?: number;
}

/** How many failures a run may have and still be timed: 3, or 0.1% of its tests. */
export function failureAllowance(total: number) {
  return Math.max(3, Math.floor(total / 1000));
}

/** The allowance a run is judged by: its merged parts' sum, or its own. */
export function allowanceOf(run: FailingRun) {
  return run.failureAllowance ?? failureAllowance(run.tests?.total ?? 0);
}

/**
 * How many unhandled errors a run reported. Repeats of one origin are listed once with a
 * "×n" suffix (unhandledErrorOrigins), so each counts n times.
 */
export function unhandledCount(run: FailingRun) {
  if (!run.unhandledErrors) return 0;
  const counted = (run.unhandledErrorOrigins ?? []).reduce(
    (sum, origin) => sum + Number(/ ×(\d+)$/.exec(origin)?.[1] ?? 1),
    0
  );
  return Math.max(1, counted);
}

/** Unexpected failing tests, counted or named, whichever is more. */
function failedTestCount(run: FailingRun) {
  const accepted = run.acceptedFailures?.length ?? 0;
  return Math.max(Math.max(0, (run.tests?.failed ?? 0) - accepted), run.failedTests?.length ?? 0);
}

/** Every failure a run had: failing tests and unhandled errors, each counted. */
export function failureCount(run: FailingRun) {
  return failedTestCount(run) + unhandledCount(run);
}

/**
 * A named failure that is a whole test file: one that failed to load or whose top-level code
 * threw (Vitest names the file alone), or Jest's "Test suite failed to run". None of its
 * tests ran, so the run didn't time the suite it says it did.
 */
export function isFileFailure(name: string) {
  return !name.includes(" > ") || name.endsWith(" > Test suite failed to run");
}

/**
 * What failed in a run, by name: its unexpected failing tests (a count for any the runner
 * didn't name), then its unhandled errors as "Unhandled <class> in <file>". Accepted known
 * failures aren't failures.
 */
export function failuresOf(run: FailingRun): string[] {
  const named = run.failedTests ?? [];
  const unnamed = failedTestCount(run) - named.length;
  const unhandled = run.unhandledErrorOrigins?.length
    ? run.unhandledErrorOrigins.map((origin) => `Unhandled ${origin}`)
    : run.unhandledErrors
      ? ["Unhandled error"]
      : [];
  return [
    ...named,
    ...(unnamed > 0
      ? [`${unnamed} failing test${unnamed === 1 ? "" : "s"} the runner didn't name`]
      : []),
    ...unhandled
  ];
}

export type RunOutcome = "passed" | "tolerated" | "failed";

export function runOutcome(run: FailingRun): RunOutcome {
  const tests = failedTestCount(run);
  const failing =
    run.exitCode !== 0 ||
    tests > 0 ||
    Boolean(run.unhandledErrors) ||
    Boolean(run.environmentError) ||
    Boolean(run.timeouts);
  if (!failing) return "passed";
  if (typeof run.exitCode !== "number" || run.environmentError || run.timeouts) return "failed";
  // A report that doesn't say whether it had unhandled errors can't show it had few.
  if (run.unhandledErrors === undefined) return "failed";
  if (!run.tests?.total || !run.tests.passed) return "failed";
  // A failing exit needs a reason the run names: tests or unhandled errors.
  if (tests === 0 && !run.unhandledErrors) return "failed";
  if (run.failedTests?.some(isFileFailure)) return "failed";
  return failureCount(run) <= allowanceOf(run) ? "tolerated" : "failed";
}
