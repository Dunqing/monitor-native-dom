import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { failureAllowance, failuresOf, runOutcome } from "./benchmark-failures.js";
import { reportOutcome } from "./benchmark.js";

const counts = (failed: number, total = 1000) => ({
  passed: total - failed,
  failed,
  skipped: 0,
  todo: 0,
  total
});

describe("runOutcome", () => {
  it("passes a clean run and one whose only failures are accepted", () => {
    expect(runOutcome({ exitCode: 0, tests: counts(0) })).toBe("passed");
    expect(runOutcome({ exitCode: 0, tests: counts(1), acceptedFailures: ["a > accepted"] })).toBe(
      "passed"
    );
  });

  it("tolerates a few failing tests or unhandled errors after every test ran", () => {
    expect(runOutcome({ exitCode: 1, tests: counts(1), failedTests: ["a > flaky"] })).toBe(
      "tolerated"
    );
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
        exitCode: 1,
        tests: counts(3),
        failedTests: ["a > one", "a > two", "a > three"]
      })
    ).toBe("tolerated");
  });

  it("fails more failures than the allowance: 3, or 0.1% of the tests", () => {
    expect(failureAllowance(10)).toBe(3);
    expect(failureAllowance(9462)).toBe(9);
    const four = ["a > 1", "a > 2", "a > 3", "a > 4"];
    expect(runOutcome({ exitCode: 1, tests: counts(4), failedTests: four })).toBe("failed");
    expect(runOutcome({ exitCode: 1, tests: counts(4, 5000), failedTests: four })).toBe(
      "tolerated"
    );
    // Failures and unhandled errors count together.
    expect(
      runOutcome({
        exitCode: 1,
        tests: counts(3),
        failedTests: four.slice(0, 3),
        unhandledErrors: true
      })
    ).toBe("failed");
  });

  it("fails a run that can't stand for the suite's time", () => {
    const flaky = { tests: counts(1), failedTests: ["a > flaky"] };
    expect(runOutcome({ ...flaky, exitCode: null })).toBe("failed");
    expect(runOutcome({ ...flaky, exitCode: 1, timeouts: 1 })).toBe("failed");
    expect(runOutcome({ ...flaky, exitCode: 1, environmentError: "boom" })).toBe("failed");
    expect(runOutcome({ exitCode: 1, failedTests: ["a > flaky"] })).toBe("failed");
    // A failing exit with no failure named or counted.
    expect(runOutcome({ exitCode: 1, tests: counts(0), failedTests: [] })).toBe("failed");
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
    expect(
      reportOutcome(
        report({ results: [{ exitCode: 1, tests: counts(1), failedTests: ["a > flaky"] }] })
      )
    ).toEqual({ outcome: "tolerated", failures: ["a > flaky"] });
    expect(reportOutcome(report({ runs: [{ exitCode: 0, tests: counts(0) }] }))).toEqual({
      outcome: "passed",
      failures: []
    });
    expect(
      reportOutcome(
        report({
          results: [
            { exitCode: 1, tests: counts(1), failedTests: ["a > flaky"] },
            { exitCode: null, tests: counts(0) }
          ]
        })
      )?.outcome
    ).toBe("failed");
    expect(reportOutcome(report({ results: [] }))).toBeUndefined();
  });
});
