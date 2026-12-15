import { describe, expect, it } from "vitest";
import { maxPeakMemory } from "./realworld-memory.js";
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

  it("keeps the huge-page reading from the tree peak even if another process peaked higher", () => {
    const small = { peakPssMB: 80, peakProcessPssMB: 70, anonHugePagesAtPeakPssMB: 40 };
    const large = { peakPssMB: 90, peakProcessPssMB: 60, anonHugePagesAtPeakPssMB: 0 };
    for (const [a, b] of [
      [small, large],
      [large, small]
    ] as const) {
      const expected = { peakPssMB: 90, peakProcessPssMB: 70, anonHugePagesAtPeakPssMB: 0 };
      expect(maxPeakMemory(a, b)).toMatchObject(expected);
      const report = mergeReports([
        { shard: { index: 1, count: 2 }, results: [run("1/2", 10, a)] },
        { shard: { index: 2, count: 2 }, results: [run("2/2", 10, b)] }
      ]);
      expect(report.results?.[0]).toMatchObject(expected);
    }
  });

  it("keeps the browser sampler's raw reading with the highest tree PSS", () => {
    const sample = (peakTreePssKB: number, anonHugePagesAtPeakPssKB: number) => ({
      project: "preact",
      mode: "native-dom",
      index: 1,
      exitCode: 0,
      peakTreePssKB,
      anonHugePagesAtPeakPssKB
    });
    const report = mergeReports([
      { shard: { index: 1, count: 2 }, runs: [sample(8192, 4096)] },
      { shard: { index: 2, count: 2 }, runs: [sample(10240, 2048)] }
    ]);
    expect(report.runs?.[0]).toMatchObject(sample(10240, 2048));
  });

  it("does not substitute a smaller shard's reading for a missing peak reading", () => {
    const a = { peakPssMB: 20, anonHugePagesAtPeakPssMB: 10 };
    const b = { peakPssMB: 30 };
    expect(maxPeakMemory(a, b).anonHugePagesAtPeakPssMB).toBeUndefined();
    const report = mergeReports([
      { shard: { index: 1, count: 2 }, results: [run("1/2", 10, a)] },
      { shard: { index: 2, count: 2 }, results: [run("2/2", 10, b)] }
    ]);
    expect(report.results?.[0]).not.toHaveProperty("anonHugePagesAtPeakPssMB");
  });

  it("keeps a failing shard's exit code and drops counts a shard didn't print", () => {
    const merged = mergeReports([
      { shard: { index: 1, count: 2 }, results: [run("1/2", 50, { tests: undefined })] },
      { shard: { index: 2, count: 2 }, results: [run("2/2", 30, { exitCode: 1 })] }
    ]);
    expect(merged.results![0]).toMatchObject({ exitCode: 1, tests: undefined });
  });

  it("refuses mixed harness reports even when sampling intervals match", () => {
    const a = { shard: { index: 1, count: 2 }, results: [run("1/2", 10)], pssIntervalMs: 500 };
    const b = { shard: { index: 2, count: 2 }, runs: [], pssIntervalMs: 500 };
    expect(() => mergeReports([a, b])).toThrow(/same harness/);
    expect(() => mergeReports([b, a])).toThrow(/same harness/);
  });

  it("totals the available samples in either order without inventing missing readings", () => {
    const part = (index: number, pssSamples?: number) => ({
      shard: { index, count: 2 },
      runs: [
        {
          project: "preact",
          mode: "native-dom",
          index: 1,
          ...(pssSamples === undefined ? {} : { pssSamples })
        }
      ]
    });
    const a = part(1, 3);
    const b = part(2, 4);
    for (const pair of [
      [a, b],
      [b, a]
    ]) {
      expect(mergeReports(pair).runs?.[0]?.pssSamples).toBe(7);
    }
    expect(mergeReports([part(1), b]).runs?.[0]?.pssSamples).toBe(4);
    expect(mergeReports([part(1), part(2)]).runs?.[0]).not.toHaveProperty("pssSamples");
  });

  it("rejects shards measured with different thread or memory settings", () => {
    const a = { shard: { index: 1, count: 2 }, runs: [], pssIntervalMs: 500 };
    const b = { ...a, shard: { index: 2, count: 2 } };
    const threadEnv = { RAYON_NUM_THREADS: "1", TOKIO_WORKER_THREADS: "1" };
    expect(() => mergeReports([a, { ...b, threadEnv }])).toThrow(/thread settings/);
    expect(() =>
      mergeReports([
        { ...a, threadEnv },
        { ...b, threadEnv: { ...threadEnv, TOKIO_WORKER_THREADS: "2" } }
      ])
    ).toThrow(/thread settings/);
    expect(() => mergeReports([a, { ...b, pssIntervalMs: undefined }])).toThrow(/memory sampling/);
    expect(
      mergeReports([
        { ...a, threadEnv },
        { ...b, threadEnv }
      ])
    ).toMatchObject({
      threadEnv,
      pssIntervalMs: 500
    });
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

  it("combines the parts' test identities, counts and pools, whatever the argument order", () => {
    const workload = (digest: string, count: number, isolate: boolean) => ({
      digest,
      count,
      pools: ["forks"],
      domPools: ["forks"],
      domIsolate: [isolate]
    });
    const report = (index: number, digest: string, count: number) => ({
      shard: { index, count: 2 },
      results: [
        run(`${index}/2`, count - 1, {
          workload: workload(digest, count, index === 1),
          timeouts: 1,
          realmLeakWarnings: 2,
          realmLeakCapped: index === 2
        })
      ]
    });
    const forward = mergeReports([report(1, "a", 10), report(2, "b", 20)]).results![0]!;
    const backward = mergeReports([report(2, "b", 20), report(1, "a", 10)]).results![0]!;
    expect(forward.workload).toEqual(backward.workload);
    expect(forward.workload).toMatchObject({
      count: 30,
      pools: ["forks"],
      domIsolate: [false, true]
    });
    expect(forward.timeouts).toBe(2);
    expect(forward.realmLeakWarnings).toBe(4);
    expect(forward.realmLeakCapped).toBe(true);
    // A part without one leaves the whole unverified.
    const partial = report(2, "b", 20);
    delete (partial.results[0] as { workload?: unknown }).workload;
    expect(mergeReports([report(1, "a", 10), partial]).results![0]!.workload).toBeUndefined();
  });
});
