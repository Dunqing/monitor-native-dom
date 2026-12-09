import { describe, expect, it } from "vitest";
import { mergeReports } from "./realworld-merge.js";
import { parseShard, shardArgument } from "./realworld-shard.js";

describe("--shard", () => {
  it("parses i/n and rejects anything else", () => {
    expect(parseShard("2/4")).toEqual({ index: 2, count: 4 });
    for (const value of ["0/4", "5/4", "2", "a/b", "1/0", ""]) {
      expect(() => parseShard(value)).toThrow(/--shard expects/);
    }
  });

  it("composes with --jest-shards so the parts of all shards cover every file once", () => {
    expect(shardArgument(undefined)).toBeUndefined();
    expect(shardArgument({ index: 2, count: 3 })).toBe("--shard=2/3");
    expect(shardArgument(undefined, { index: 2, count: 4 })).toBe("--shard=2/4");
    const parts = [1, 2, 3].flatMap((index) =>
      [1, 2].map((sub) => shardArgument({ index, count: 3 }, { index: sub, count: 2 }))
    );
    expect(parts).toEqual(["1/6", "2/6", "3/6", "4/6", "5/6", "6/6"].map((s) => `--shard=${s}`));
  });
});

describe("mergeReports", () => {
  const run = (shard: string, passed: number, extra: Record<string, unknown> = {}) => ({
    suite: "n8n",
    dom: "native-dom",
    index: 1,
    shard,
    exitCode: 0,
    wallMs: 1000,
    peakPssMB: passed,
    tests: { passed, failed: 0, skipped: 1, todo: 0, total: passed + 1 },
    failedTests: [],
    ...extra
  });

  it("sums counts and wall times and keeps the largest peak", () => {
    const merged = mergeReports([
      { shard: { index: 2, count: 2 }, results: [run("2/2", 30, { failedTests: ["b > t"] })] },
      { shard: { index: 1, count: 2 }, results: [run("1/2", 50)] }
    ]);
    expect(merged.shards).toEqual({ count: 2, merged: [1, 2] });
    expect(merged.results).toEqual([
      expect.objectContaining({
        wallMs: 2000,
        peakPssMB: 50,
        tests: { passed: 80, failed: 0, skipped: 2, todo: 0, total: 82 },
        failedTests: ["b > t"]
      })
    ]);
    expect(merged.results![0]).not.toHaveProperty("shard");
  });

  it("keeps a failing shard's exit code and drops counts a shard didn't print", () => {
    const merged = mergeReports([
      { shard: { index: 1, count: 2 }, results: [run("1/2", 50, { tests: undefined })] },
      { shard: { index: 2, count: 2 }, results: [run("2/2", 30, { exitCode: 1 })] }
    ]);
    expect(merged.results![0]).toMatchObject({ exitCode: 1, tests: undefined });
  });

  it("refuses a missing or repeated shard", () => {
    expect(() => mergeReports([{ shard: { index: 1, count: 2 }, results: [] }])).toThrow(
      /missing 2/
    );
    expect(() =>
      mergeReports([
        { shard: { index: 1, count: 2 }, results: [] },
        { shard: { index: 1, count: 2 }, results: [] }
      ])
    ).toThrow(/once each/);
    expect(() => mergeReports([{ results: [] }])).toThrow(/same shard count/);
  });
});
