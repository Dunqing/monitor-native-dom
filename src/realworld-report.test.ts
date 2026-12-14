import { describe, expect, it } from "vitest";
import {
  formatRun,
  type OwnCostRun,
  ownCostSkipReason,
  summarizeOwnCost,
  summarizeSuites
} from "./realworld-report.js";
import { type RunResult } from "./realworld-runner.js";

const run = (dom: RunResult["dom"], exitCode: number | null, wallMs: number) =>
  ({ suite: "s", dom, index: 1, exitCode, wallMs, environmentMs: 10 }) as RunResult;

const profiled = (dom: OwnCostRun["dom"], failed?: true) =>
  ({ suite: "s", dom, index: 1, wallMs: 1, domCpuMs: 5, failed }) as OwnCostRun;

describe("formatRun", () => {
  it("distinguishes zero huge pages at peak PSS from unavailable data", () => {
    const result = {
      ...run("native-dom", 0, 100),
      failedTests: [],
      acceptedFailures: [],
      peakPssMB: 100
    };
    expect(formatRun("run", result)).not.toContain("anonHugeAtPeak=");
    expect(formatRun("run", { ...result, anonHugePagesAtPeakPssMB: 0 })).toContain(
      "anonHugeAtPeak=0MB"
    );
  });
});

describe("failing DOMs in a comparison", () => {
  it("marks the summaries of a DOM with a failing timed run", () => {
    const summaries = summarizeSuites([
      run("native-dom", 0, 100),
      run("happy-dom", 1, 120),
      run("jsdom", 0, 150)
    ]);
    expect(summaries["s\u0000native-dom"]?.failing).toBeUndefined();
    expect(summaries["s\u0000happy-dom"]?.failing).toBe(true);
    expect(summaries["s\u0000happy-dom"]?.wallMs?.median).toBe(120);
    expect(summaries["s\u0000jsdom"]?.failing).toBeUndefined();
  });

  it("marks own cost failing for a failed profiled run or a failing timed run", () => {
    const ownCost = summarizeOwnCost(
      [run("native-dom", 0, 100), run("happy-dom", 0, 120), run("jsdom", 1, 150)],
      [profiled("native-dom"), profiled("happy-dom", true), profiled("jsdom")]
    );
    expect(ownCost.s?.["native-dom"]?.failing).toBeUndefined();
    expect(ownCost.s?.["happy-dom"]?.failing).toBe(true);
    expect(ownCost.s?.jsdom?.failing).toBe(true);
  });
});

describe("ownCostSkipReason", () => {
  const failed = { exitCode: 1, unhandledErrors: false, failedTests: ["a > t"] };
  it("profiles a run that failed only on tests", () => {
    expect(ownCostSkipReason(failed)).toBeUndefined();
    expect(ownCostSkipReason({ ...failed, exitCode: 0, failedTests: [] })).toBeUndefined();
  });
  it("skips crashes, timeouts and the wrong environment", () => {
    expect(ownCostSkipReason({ ...failed, exitCode: null })).toMatch(/signal/);
    expect(ownCostSkipReason({ ...failed, failedTests: [] })).toMatch(/crash/);
    expect(ownCostSkipReason({ ...failed, unhandledErrors: true })).toMatch(/unhandled/);
    expect(ownCostSkipReason({ ...failed, timeouts: 2 })).toMatch(/timed out/);
    expect(ownCostSkipReason({ ...failed, environmentError: "x" })).toMatch(/environment/);
  });
});
