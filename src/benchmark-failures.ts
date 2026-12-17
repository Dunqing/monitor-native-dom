// Which failing runs still measure the suite. A benchmark round times the whole suite, and a
// test or two failing (flaky ones, mostly) leaves that time as good as a clean run's: every
// test still ran, and the workload fingerprint counts a failed test as one that ran. Such a run
// is tolerated: it neither stops the benchmark nor fails the job, and its failures are recorded
// by name for the summary and the dashboard, to look into later. Correctness is the
// Compatibility workflow's job, which fails on any unexpected failure.
//
// A run is not tolerated, and fails as before, when it can't stand for the suite's time: it was
// killed or crashed, its environment failed, its counts are missing, it failed with nothing to
// show why, a test or hook timed out (each one adds its timeout to the wall time), or more
// tests failed than the allowance.
import type { TestCounts } from "./realworld-output.js";

/** A timed run as both reports give it: realworld.ts's results or browser-mode.ts's runs. */
export interface FailingRun {
  exitCode?: number | null;
  tests?: TestCounts;
  failedTests?: string[];
  acceptedFailures?: string[];
  unhandledErrors?: boolean;
  unhandledErrorOrigins?: string[];
  environmentError?: string;
  timeouts?: number;
}

/** How many failures a run may have and still be timed: 3, or 0.1% of its tests. */
export function failureAllowance(total: number) {
  return Math.max(3, Math.floor(total / 1000));
}

/**
 * What failed in a run, by name: its unexpected failing tests (a count for any the runner
 * didn't name), then its unhandled errors as "Unhandled <class> in <file>". Accepted known
 * failures aren't failures.
 */
export function failuresOf(run: FailingRun): string[] {
  const named = run.failedTests ?? [];
  const unnamed =
    Math.max(0, (run.tests?.failed ?? 0) - (run.acceptedFailures?.length ?? 0)) - named.length;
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
  const accepted = run.acceptedFailures?.length ?? 0;
  const failedCount = Math.max(0, (run.tests?.failed ?? 0) - accepted);
  const named = run.failedTests?.length ?? 0;
  const failing =
    run.exitCode !== 0 ||
    failedCount > 0 ||
    named > 0 ||
    Boolean(run.unhandledErrors) ||
    Boolean(run.environmentError) ||
    Boolean(run.timeouts);
  if (!failing) return "passed";
  if (typeof run.exitCode !== "number" || run.environmentError || run.timeouts) return "failed";
  if (!run.tests?.total || !run.tests.passed) return "failed";
  // A failing exit needs a reason the run names: tests or unhandled errors.
  if (failedCount === 0 && named === 0 && !run.unhandledErrors) return "failed";
  const unhandled = run.unhandledErrors ? Math.max(1, run.unhandledErrorOrigins?.length ?? 0) : 0;
  return Math.max(failedCount, named) + unhandled <= failureAllowance(run.tests.total)
    ? "tolerated"
    : "failed";
}
