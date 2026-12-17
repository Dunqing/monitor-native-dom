// Reading test runners' output.

import { matchesGlob } from "node:path";
import { stripVTControlCharacters } from "node:util";

export function parseWorkload(output: string):
  | {
      digest: string;
      count: number;
      pools: string[];
      domPools?: string[];
      domIsolate?: boolean[];
      /** Each test file's fingerprint: which tests it ran, by name. */
      files?: Record<string, string>;
    }
  | undefined {
  const match = /^\[native-dom:workload\] (\{.*\})$/m.exec(output);
  return match ? JSON.parse(match[1]) : undefined;
}

export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  total: number;
}

/**
 * The test counts from the runner's summary: Vitest's "Tests  2 failed | 257
 * passed | 3 skipped (262)" or Jest's "Tests: 2 failed, 3 skipped, 257 passed,
 * 262 total". Known failures skipped by name count as skipped.
 */
export function parseTestCounts(output: string): TestCounts | undefined {
  const plain = stripVTControlCharacters(output);
  const line =
    /^\s*Tests\s{2,}(.+\(\d+\))\s*$/m.exec(plain)?.[1] ??
    /^Tests:\s+(.+total)\s*$/m.exec(plain)?.[1];
  if (!line) {
    return undefined;
  }
  const counts: TestCounts = { passed: 0, failed: 0, skipped: 0, todo: 0, total: 0 };
  for (const [, count, label] of line.matchAll(/(\d+) (passed|failed|skipped|todo|total)/g)) {
    counts[label as keyof TestCounts] = Number(count);
  }
  const vitestTotal = /\((\d+)\)$/.exec(line);
  if (vitestTotal) {
    counts.total = Number(vitestTotal[1]);
  }
  return counts;
}

/**
 * Whether Vitest's summary reports unhandled errors ("Errors  6 errors"). The
 * summary goes to stdout and the errors to stderr, so check the whole output:
 * with a long stderr, the summary falls out of any tail of it.
 */
export function hasUnhandledErrors(output: string): boolean {
  return /^\s+Errors\s+\d/m.test(stripVTControlCharacters(output));
}

/**
 * Where Vitest's unhandled errors came from, as "TypeError in src/a.test.ts (latest test: b)",
 * counted when repeated. Only the error's class, never its message or stack: public logs can't
 * carry native-dom's internals, but the file and test locate the problem.
 */
export function unhandledErrorOrigins(output: string): string[] {
  const plain = stripVTControlCharacters(output);
  const counts = new Map<string, number>();
  for (const block of plain.split(/^⎯+ Unhandled (?:Error|Rejection) ⎯+$/m).slice(1)) {
    const name = /^\s*([A-Za-z_$][\w$]*)(?::|\s*$)/m.exec(block)?.[1] ?? "error";
    const file = /This error originated in "([^"]+)" test file/.exec(block)?.[1];
    const test = /The latest test that might've caused the error is "([^"]+)"/.exec(block)?.[1];
    const origin = `${name} in ${file ?? "an unknown file"}${test ? ` (latest test: ${test})` : ""}`;
    counts.set(origin, (counts.get(origin) ?? 0) + 1);
  }
  return [...counts].map(([origin, n]) => (n > 1 ? `${origin} ×${n}` : origin));
}

/**
 * The tests and hooks that timed out: Vitest's "Test timed out in 5000ms" and
 * "Hook timed out in 10000ms", Jest's "Exceeded timeout of 5000 ms for a test".
 */
export function countTimeouts(output: string): number {
  return (
    output.match(
      /\b(?:Test|Hook) timed out in \d+ms|\bExceeded timeout of \d+ ms for a (?:test|hook)/g
    )?.length ?? 0
  );
}

/**
 * Counts native-dom's [NATIVE_DOM_REALM_LEAK] warnings, one per realm a worker
 * kept alive after its file finished. Each worker prints at most three, the
 * third saying that later ones aren't reported, so a capped count is a floor.
 */
export function countRealmLeakWarnings(output: string): { count: number; lowerBound: boolean } {
  const lines = output.split("\n").filter((line) => line.includes("[NATIVE_DOM_REALM_LEAK]"));
  return {
    count: lines.length,
    lowerBound: lines.some((line) => line.includes("Further retained realms"))
  };
}

/**
 * Splits a run's failing tests, "file > test" names, into the unexpected
 * failures, which fail the run, and the failures of known failures that run in
 * place, which are accepted. Known-failure names leave the file out.
 */
/** The known failures a run on `dom` accepts: those listing it, and native-dom for entries with none. */
export function acceptedIn<T extends { doms?: string[] }>(failures: T[], dom: string): T[] {
  return failures.filter((failure) => (failure.doms ?? ["native-dom"]).includes(dom));
}

export function splitFailedTests(
  failedTests: string[],
  knownFailures: { test: string; runInPlace?: boolean }[]
): { unexpected: string[]; accepted: string[] } {
  const inPlace = new Set(
    knownFailures.filter((failure) => failure.runInPlace).map((failure) => failure.test)
  );
  const unexpected: string[] = [];
  const accepted: string[] = [];
  for (const test of failedTests) {
    (inPlace.has(test.slice(test.indexOf(" > ") + 3)) ? accepted : unexpected).push(test);
  }
  return { unexpected, accepted };
}

// An attempt label: "5 times", "initial run", "2nd retry", "1st repeat",
// "2nd retry of 1st repeat" or "3 times in 2nd retry".
const attempt = String.raw`(?:\d+ times(?: in [^,()]+)?|initial run|\d+(?:st|nd|rd|th) (?:retry|repeat)(?: of \d+(?:st|nd|rd|th) repeat)?)`;
const attemptSuffix = new RegExp(String.raw` \(${attempt}(?:, ${attempt})*\)$`);

/**
 * A test name from Vitest's " FAIL " summary line without what Vitest appends
 * to it: the attempts that failed with the error printed below, as in
 * "(5 times)" when several attempts or tests share an error, and the file as
 * " [ path ]". Known failures name the test without them.
 */
export function stripFailureSuffix(name: string): string {
  return name.replace(/ \[ [^\]]+ \]$/, "").replace(attemptSuffix, "");
}

// With colors on, as in CI, Vitest prints a project's name as black text on a
// background color (formatProjectName) instead of "|project|"; stripped of its
// escapes it would read " project  file > test" and match no other run's name.
const coloredProjectLabel =
  /\u001b\[30m\u001b\[(?:4[0-7]|10[0-7])m [^\u001b]+ \u001b\[49m\u001b\[39m /g;

// Vitest's summary lists each failure once as " FAIL  [|project| ]file > test",
// with suffixes that stripFailureSuffix removes.
export function failedVitestTests(output: string): string[] {
  const failed = new Set<string>();
  const plain = stripVTControlCharacters(output.replace(coloredProjectLabel, ""));
  for (const line of plain.split("\n")) {
    const match = /^ FAIL +(?:\|[^|]+\| )?(.+ > .+)$/.exec(line);
    if (match) {
      failed.add(stripFailureSuffix(match[1].trim()));
      continue;
    }
    // A file that failed to load, or whose top-level code threw, runs no
    // tests: Vitest names it alone, as "path [ path ]".
    const file = /^ FAIL +(?:\|[^|]+\| )?(\S+) \[ \S+ \]$/.exec(line);
    if (file) failed.add(file[1]);
  }
  return [...failed];
}

// Jest prints "● describe › test" headers for each failure. They are turned
// into "file > describe > test" names, as failedVitestTests gives for Vitest,
// using the FAIL line of the file they follow.
export function failedJestTests(output: string): string[] {
  const failed = new Set<string>();
  let file = "";
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    // Jest repeats failures without project names in the final summary.
    if (line === "Summary of all failing tests" && failed.size > 0) break;
    const fileMatch = /^FAIL +(.+?)(?: \([^)]+\))?$/.exec(line);
    if (fileMatch) {
      file = fileMatch[1];
      continue;
    }
    const match = /^ {2}● (.+ › .+|[^›]+)$/.exec(line);
    if (match && !match[1].startsWith("Console")) {
      failed.add(`${file} > ${match[1].trim().split(" › ").join(" > ")}`);
    }
  }
  return [...failed];
}

/**
 * The files a run's workload names that an excluded-file glob matches: files the
 * suite's config ran although the harness excluded them.
 */
export function excludedFilesRan(globs: string[], files: string[] | undefined): string[] {
  if (!files || globs.length === 0) return [];
  return files.filter((file) => globs.some((glob) => matchesGlob(file, glob)));
}
