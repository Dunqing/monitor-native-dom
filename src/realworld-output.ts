// Reading test runners' output.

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
  // oxlint-disable-next-line no-control-regex
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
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
