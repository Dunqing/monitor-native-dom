import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { plan } from "./nightly-plan.js";
import { summarize } from "./nightly-summary.js";

describe("nightly-plan", () => {
  it("puts every suite and browser-mode project in one job, shards expanded", () => {
    const jobs = plan();
    expect(new Set(jobs.map((job) => job.id)).size).toBe(jobs.length);
    expect(
      jobs.filter((job) => job.id.startsWith("n8n-")).map((job) => job.entries[0]!.shard)
    ).toEqual(["1/4", "2/4", "3/4", "4/4"]);
    const tanstack = jobs.find((job) => job.id === "tanstack-query")!;
    expect(tanstack.checkouts).toBe("tanstack-query");
    expect(tanstack.paired).toBe("tanstack-react-query");
    expect(jobs.find((job) => job.id === "mattermost-1of2")!.large).toBe(true);
  });
});

describe("nightly-summary", () => {
  const meta = (id: string, name: string, shard: string, exitCode = 0) => ({
    id,
    kind: "suite",
    name,
    shard,
    exitCode,
    wallSeconds: 1
  });
  const report = (shard: { index: number; count: number }, passed: number, exitCode = 0) => ({
    shard,
    results: [
      {
        suite: "n8n",
        dom: "native-dom",
        index: 1,
        exitCode,
        wallMs: 1,
        tests: {
          passed,
          failed: exitCode ? 1 : 0,
          skipped: 0,
          todo: 0,
          total: passed + (exitCode ? 1 : 0)
        },
        failedTests: exitCode ? ["a > b"] : []
      }
    ]
  });

  it("merges shards and alerts on a failing one and on a slower paired suite", () => {
    const dir = mkdtempSync(join(tmpdir(), "nightly-test-"));
    const write = (name: string, value: unknown) =>
      writeFileSync(join(dir, name), JSON.stringify(value, null, 2));
    write("suite-n8n-1of2.meta.json", meta("suite-n8n-1of2", "n8n", "1/2"));
    write("suite-n8n-1of2.json", report({ index: 1, count: 2 }, 10));
    write("suite-n8n-2of2.meta.json", meta("suite-n8n-2of2", "n8n", "2/2", 1));
    write("suite-n8n-2of2.json", report({ index: 2, count: 2 }, 5, 1));
    write("paired-vueuse.json", {
      summaries: [
        {
          suite: "vueuse",
          rounds: 5,
          medianMs: { base: 1, head: 1.2, aa: 1.2 },
          ratio: { median: 1.2, min: 1.15, max: 1.25 },
          aa: { median: 1, min: 0.98, max: 1.02 },
          verdict: "slower"
        }
      ]
    });
    const { markdown, alerts } = summarize(dir, "abc");
    expect(markdown).toContain("| n8n | suite | 2 | fail | 15 | 1 |");
    expect(alerts).toEqual([
      "n8n: fail, 1 unexpected failing tests",
      "vueuse: paired timing slower (+20.0%, A/A +0.0%)"
    ]);
  });
});
