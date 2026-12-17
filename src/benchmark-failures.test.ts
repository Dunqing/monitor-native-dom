import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  failureAllowance,
  failureCount,
  failuresOf,
  runOutcome,
  unhandledCount
} from "./benchmark-failures.js";
import { reportOutcome } from "./benchmark.js";
import { mergeReports } from "./realworld-merge.js";

const counts = (failed: number, total = 1000) => ({
  passed: total - failed,
  failed,
  skipped: 0,
  todo: 0,
  total
});
// A run that failed one test, as both runners report it.
const flaky = {
  exitCode: 1,
  tests: counts(1),
  failedTests: ["a.spec.ts > flaky"],
  unhandledErrors: false
};

describe("runOutcome", () => {
  it("passes a clean run and one whose only failures are accepted", () => {
    expect(runOutcome({ exitCode: 0, tests: counts(0), unhandledErrors: false })).toBe("passed");
    expect(
      runOutcome({
        exitCode: 0,
        tests: counts(1),
        acceptedFailures: ["a > accepted"],
        unhandledErrors: false
      })
    ).toBe("passed");
  });

  it("tolerates a few failing tests or unhandled errors after every test ran", () => {
    expect(runOutcome(flaky)).toBe("tolerated");
    expect(
      runOutcome({
        exitCode: 1,
        tests: counts(0),
        failedTests: [],
        unhandledErrors: true,
        unhandledErrorOrigins: ["ReferenceError in a.spec.ts"]
      })
    ).toBe("tolerated");
    expect(
      runOutcome({
        ...flaky,
        tests: counts(3),
        failedTests: ["a > one", "a > two", "a > three"]
      })
    ).toBe("tolerated");
  });

  it("fails more failures than the allowance: 3, or 0.1% of the tests", () => {
    expect(failureAllowance(10)).toBe(3);
    expect(failureAllowance(9462)).toBe(9);
    const four = ["a > 1", "a > 2", "a > 3", "a > 4"];
    expect(runOutcome({ ...flaky, tests: counts(4), failedTests: four })).toBe("failed");
    expect(runOutcome({ ...flaky, tests: counts(4, 5000), failedTests: four })).toBe("tolerated");
    // Failures and unhandled errors count together.
    expect(
      runOutcome({
        ...flaky,
        tests: counts(3),
        failedTests: four.slice(0, 3),
        unhandledErrors: true
      })
    ).toBe("failed");
    // Unnamed failing tests count one by one.
    expect(runOutcome({ ...flaky, tests: counts(50), failedTests: [] })).toBe("failed");
  });

  it("counts every repeat of an unhandled error", () => {
    const repeated = {
      exitCode: 1,
      tests: counts(0),
      failedTests: [],
      unhandledErrors: true,
      unhandledErrorOrigins: ["TypeError in a.ts ×40", "ReferenceError in b.ts"]
    };
    expect(unhandledCount(repeated)).toBe(41);
    expect(runOutcome(repeated)).toBe("failed");
    expect(unhandledCount({ unhandledErrors: true })).toBe(1);
    expect(unhandledCount({ unhandledErrors: false, unhandledErrorOrigins: ["x ×9"] })).toBe(0);
    expect(failureCount({ ...flaky, unhandledErrors: true })).toBe(2);
  });

  it("fails a run that can't stand for the suite's time", () => {
    expect(runOutcome({ ...flaky, exitCode: null })).toBe("failed");
    expect(runOutcome({ ...flaky, timeouts: 1 })).toBe("failed");
    expect(runOutcome({ ...flaky, environmentError: "boom" })).toBe("failed");
    expect(runOutcome({ ...flaky, tests: undefined })).toBe("failed");
    // A failing exit with no failure named or counted.
    expect(runOutcome({ ...flaky, tests: counts(0), failedTests: [] })).toBe("failed");
    // A report that doesn't say whether it had unhandled errors.
    expect(runOutcome({ ...flaky, unhandledErrors: undefined })).toBe("failed");
    // A whole file that failed: none of its tests ran.
    expect(runOutcome({ ...flaky, failedTests: ["src/a.spec.ts"] })).toBe("failed");
    expect(
      runOutcome({ ...flaky, failedTests: ["src/a.test.ts > Test suite failed to run"] })
    ).toBe("failed");
  });

  it("judges a merged split suite by its parts' allowances summed", () => {
    const part = (failed: number, index: number) => ({
      shard: { index, count: 4 },
      results: [
        {
          suite: "s",
          dom: "native-dom",
          index: 1,
          ...flaky,
          tests: counts(failed, 2000),
          failedTests: Array.from({ length: failed }, (_, i) => `a > ${i}`)
        }
      ]
    });
    const merged = mergeReports([part(3, 1), part(3, 2), part(3, 3), part(3, 4)]).results![0]!;
    expect(merged.failureAllowance).toBe(12);
    expect(runOutcome(merged)).toBe("tolerated");
  });
});

describe("failuresOf", () => {
  it("names failing tests, counts unnamed ones and lists unhandled errors", () => {
    expect(
      failuresOf({
        exitCode: 1,
        tests: counts(3),
        acceptedFailures: ["a > accepted"],
        failedTests: ["a > flaky"],
        unhandledErrors: true,
        unhandledErrorOrigins: ["ReferenceError in a.spec.ts"]
      })
    ).toEqual([
      "a > flaky",
      "1 failing test the runner didn't name",
      "Unhandled ReferenceError in a.spec.ts"
    ]);
    expect(failuresOf({ exitCode: 1, tests: counts(0), unhandledErrors: true })).toEqual([
      "Unhandled error"
    ]);
  });
});

describe("reportOutcome", () => {
  const report = (data: unknown) => {
    const file = join(mkdtempSync(join(tmpdir(), "outcome-")), "report.json");
    writeFileSync(file, JSON.stringify(data));
    return file;
  };

  it("reads a suite's or a browser project's report", () => {
    expect(reportOutcome(report({ results: [flaky] }))).toEqual({
      outcome: "tolerated",
      failures: ["a.spec.ts > flaky"]
    });
    expect(
      reportOutcome(report({ runs: [{ exitCode: 0, tests: counts(0), unhandledErrors: false }] }))
    ).toEqual({ outcome: "passed", failures: [] });
    // A browser report from before runs recorded unhandled errors isn't tolerated.
    expect(
      reportOutcome(report({ runs: [{ ...flaky, unhandledErrors: undefined }] }))?.outcome
    ).toBe("failed");
    expect(
      reportOutcome(report({ results: [flaky, { exitCode: null, tests: counts(0) }] }))?.outcome
    ).toBe("failed");
    expect(reportOutcome(report({ results: [] }))).toBeUndefined();
  });
});
