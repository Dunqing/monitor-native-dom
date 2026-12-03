import { describe, expect, it } from "vitest";
import { hasUnhandledErrors, parseTestCounts } from "./realworld-output.js";

describe("parseTestCounts", () => {
  it("reads Vitest's summary, not the test files line", () => {
    expect(parseTestCounts(" Test Files  13 passed (13)\n      Tests  259 passed (259)\n")).toEqual(
      {
        passed: 259,
        failed: 0,
        skipped: 0,
        todo: 0,
        total: 259
      }
    );
  });

  it("reads Vitest's summary with colors and several kinds", () => {
    expect(
      parseTestCounts(
        "      Tests  \u001b[1m\u001b[31m2 failed\u001b[39m\u001b[22m | 257 passed | 3 skipped (262)\n"
      )
    ).toEqual({ passed: 257, failed: 2, skipped: 3, todo: 0, total: 262 });
  });

  it("reads Jest's summary", () => {
    expect(parseTestCounts("Tests:       1 failed, 2 skipped, 3 passed, 6 total\n")).toEqual({
      passed: 3,
      failed: 1,
      skipped: 2,
      todo: 0,
      total: 6
    });
  });

  it("returns undefined without a summary", () => {
    expect(parseTestCounts("Error: worker crashed\n")).toBeUndefined();
  });
});

describe("hasUnhandledErrors", () => {
  it("finds Vitest's Errors summary before a long stderr", () => {
    const stdout = " Test Files  1 failed (1)\n      Tests  3 passed (3)\n     Errors  6 errors\n";
    const stderr = "RangeError: Invalid child in posBefore\n    at posAtCoords\n".repeat(100);
    expect(hasUnhandledErrors(`${stdout}\n${stderr}`)).toBe(true);
  });

  it("reads the summary with colors", () => {
    expect(hasUnhandledErrors("     Errors  \u001b[1m\u001b[31m1 error\u001b[39m\u001b[22m\n")).toBe(
      true
    );
  });

  it("is false without the summary line", () => {
    expect(hasUnhandledErrors("      Tests  1 failed | 2 passed (3)\nError: boom\n")).toBe(false);
  });
});
