import { describe, expect, it } from "vitest";
import {
  excludedFilesRan,
  countRealmLeakWarnings,
  countTimeouts,
  failedJestTests,
  failedVitestTests,
  hasUnhandledErrors,
  parseTestCounts,
  acceptedIn,
  splitFailedTests,
  stripFailureSuffix,
  unhandledErrorOrigins
} from "./realworld-output.js";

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

describe("unhandledErrorOrigins", () => {
  it("names each error's class, file and latest test, never its message", () => {
    const block = (name: string, file: string, test?: string) =>
      [
        "⎯⎯⎯⎯⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯⎯⎯⎯",
        `${name}: secret native-dom detail`,
        " ❯ internal/frame.js:1:2",
        "",
        `This error originated in "${file}" test file. It doesn't mean the error was thrown inside the file itself, but while it was running.`,
        ...(test
          ? [
              `The latest test that might've caused the error is "${test}". It might mean one of the following:`
            ]
          : [])
      ].join("\n");
    const output = [
      "⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯",
      "Vitest caught 3 unhandled errors during the test run.",
      block("TypeError", "src/a.test.ts", "renders"),
      block("TypeError", "src/a.test.ts", "renders"),
      block("Error", "src/b.test.ts")
    ].join("\n");
    expect(unhandledErrorOrigins(output)).toEqual([
      "TypeError in src/a.test.ts (latest test: renders) ×2",
      "Error in src/b.test.ts"
    ]);
    expect(unhandledErrorOrigins(output).join()).not.toContain("secret");
  });

  it("is empty without unhandled errors", () => {
    expect(unhandledErrorOrigins("      Tests  3 passed (3)\n")).toEqual([]);
  });
});

describe("hasUnhandledErrors", () => {
  it("finds Vitest's Errors summary before a long stderr", () => {
    const stdout = " Test Files  1 failed (1)\n      Tests  3 passed (3)\n     Errors  6 errors\n";
    const stderr = "RangeError: Invalid child in posBefore\n    at posAtCoords\n".repeat(100);
    expect(hasUnhandledErrors(`${stdout}\n${stderr}`)).toBe(true);
  });

  it("reads the summary with colors", () => {
    expect(
      hasUnhandledErrors("     Errors  \u001b[1m\u001b[31m1 error\u001b[39m\u001b[22m\n")
    ).toBe(true);
  });

  it("is false without the summary line", () => {
    expect(hasUnhandledErrors("      Tests  1 failed | 2 passed (3)\nError: boom\n")).toBe(false);
  });
});

describe("colored test failures", () => {
  it("recognizes Vitest's colored FAIL label and test separators", () => {
    const line =
      "\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m src/a.test.ts\u001b[2m > \u001b[22mmenu\u001b[2m > \u001b[22mopens";
    expect(failedVitestTests(line)).toEqual(["src/a.test.ts > menu > opens"]);
  });

  it("leaves out a colored project label", () => {
    const line =
      "\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[42m browser (chromium) \u001b[49m\u001b[39m src/a.test.ts\u001b[2m > \u001b[22mmenu\u001b[2m > \u001b[22mopens";
    expect(failedVitestTests(line)).toEqual(["src/a.test.ts > menu > opens"]);
  });

  it("names a file that failed to load", () => {
    const output = [
      " FAIL  |unit| src/b.test.ts [ src/b.test.ts ]",
      "SyntaxError: Unexpected token",
      " FAIL  src/a.test.ts > menu > opens"
    ].join("\n");
    expect(failedVitestTests(output)).toEqual(["src/b.test.ts", "src/a.test.ts > menu > opens"]);
  });

  it("keeps the file and test name from a colored Jest failure", () => {
    const output = "\u001b[7mFAIL\u001b[27m src/a.test.ts\n  \u001b[31m●\u001b[39m menu › opens";
    expect(failedJestTests(output)).toEqual(["src/a.test.ts > menu > opens"]);
  });

  it.each(["\n", "\r\n"])("does not double-count Jest's summary (%j)", (newline) => {
    const output = [
      "FAIL Web src/a.test.ts (6.2 s)",
      "  ● menu › opens",
      "Summary of all failing tests",
      "FAIL src/a.test.ts (6.2 s)",
      "  ● menu › opens"
    ].join(newline);
    expect(failedJestTests(output)).toEqual(["Web src/a.test.ts > menu > opens"]);
  });
});

describe("splitFailedTests", () => {
  it("separates known failures that run in place from unexpected failures", () => {
    const knownFailures = [
      { test: "form > refreshes the nonce", runInPlace: true },
      // Skipped by name, so a failure under this name is unexpected.
      { test: "form > skipped" }
    ];
    expect(
      splitFailedTests(
        [
          "src/form.test.ts > form > refreshes the nonce",
          "src/form.test.ts > form > skipped",
          "src/menu.test.ts > menu > opens"
        ],
        knownFailures
      )
    ).toEqual({
      unexpected: ["src/form.test.ts > form > skipped", "src/menu.test.ts > menu > opens"],
      accepted: ["src/form.test.ts > form > refreshes the nonce"]
    });
  });
});

describe("stripFailureSuffix", () => {
  it("removes Vitest's attempt labels and file", () => {
    for (const suffix of [
      " (5 times)",
      " (initial run)",
      " (2nd retry)",
      " (2nd retry of 1st repeat)",
      " (3 times in 2nd retry, 1st repeat)",
      " (10 times) [ src/a.test.ts ]"
    ]) {
      expect(stripFailureSuffix(`src/a.test.ts > menu > opens${suffix}`)).toBe(
        "src/a.test.ts > menu > opens"
      );
    }
  });

  it("keeps parentheses that belong to the name", () => {
    expect(stripFailureSuffix("a.test.ts > renders (controlled)")).toBe(
      "a.test.ts > renders (controlled)"
    );
    expect(stripFailureSuffix("a.test.ts > runs it (2 times)x")).toBe(
      "a.test.ts > runs it (2 times)x"
    );
  });

  it("lets a stripped name match a known failure that runs in place", () => {
    expect(
      splitFailedTests(
        [stripFailureSuffix("src/form.test.ts > form > refreshes (5 times)")],
        [{ test: "form > refreshes", runInPlace: true }]
      )
    ).toEqual({ unexpected: [], accepted: ["src/form.test.ts > form > refreshes"] });
  });
});

describe("countRealmLeakWarnings", () => {
  it("counts the warnings and flags a worker that stopped reporting", () => {
    const warning = "[NATIVE_DOM_REALM_LEAK] a realm is still alive after its file finished";
    expect(countRealmLeakWarnings(["ok", warning, warning].join("\n"))).toEqual({
      count: 2,
      lowerBound: false
    });
    expect(
      countRealmLeakWarnings(
        `${warning}\n${warning} Further retained realms in this worker aren't reported.`
      )
    ).toEqual({ count: 2, lowerBound: true });
    expect(countRealmLeakWarnings("nothing here")).toEqual({ count: 0, lowerBound: false });
  });
});

describe("countTimeouts", () => {
  it("counts Vitest's and Jest's test and hook timeouts", () => {
    expect(
      countTimeouts(
        [
          "Error: Test timed out in 5000ms.",
          "Error: Hook timed out in 10000ms.",
          'thrown: "Exceeded timeout of 5000 ms for a test.',
          "AssertionError: expected 1 to be 2"
        ].join("\n")
      )
    ).toBe(3);
    expect(countTimeouts("AssertionError: expected 1 to be 2")).toBe(0);
  });
});

describe("acceptedIn", () => {
  it("accepts a known failure only in the DOMs it lists, native-dom when it lists none", () => {
    const failures = [{ test: "a" }, { test: "b", doms: ["happy-dom"] }];
    expect(acceptedIn(failures, "native-dom").map(({ test }) => test)).toEqual(["a"]);
    expect(acceptedIn(failures, "happy-dom").map(({ test }) => test)).toEqual(["b"]);
    expect(acceptedIn(failures, "jsdom")).toEqual([]);
  });
});

describe("excludedFilesRan", () => {
  it("names the workload's files an excluded glob matches", () => {
    const files = ["test/utils/index.spec.ts", "test/components/Button.spec.ts", "src/a.test.ts"];
    expect(excludedFilesRan(["test/utils/index.spec.ts", "src/**/b.test.ts"], files)).toEqual([
      "test/utils/index.spec.ts"
    ]);
    expect(excludedFilesRan(["**/a.test.ts"], files)).toEqual(["src/a.test.ts"]);
    expect(excludedFilesRan([], files)).toEqual([]);
    expect(excludedFilesRan(["src/a.test.ts"], undefined)).toEqual([]);
  });
});
