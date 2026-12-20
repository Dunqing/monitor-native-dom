import { describe, expect, it } from "vitest";
import { type PairedRun, summarizePaired } from "./realworld-paired.js";

describe("summarizePaired", () => {
  const runs = (walls: [number, number, number][]): PairedRun[] =>
    walls.flatMap(([base, head, aa], i) =>
      (
        [
          ["base", base],
          ["head", head],
          ["aa", aa]
        ] as const
      ).map(([variant, wallMs]) => ({
        suite: "s",
        variant,
        round: i + 1,
        warmup: false,
        exitCode: 0,
        workload: "same tests",
        wallMs
      }))
    );

  it("flags a ratio past the threshold that every round and the A/A agree on", () => {
    const summary = summarizePaired(
      "s",
      runs([
        [100, 115, 116],
        [102, 114, 113],
        [98, 112, 112]
      ]),
      10
    );
    expect(summary.verdict).toBe("slower");
    expect(summary.ratio.median).toBeCloseTo(1.14, 2);
  });

  it("rejects a persuasive-looking result if a sample is missing or tests differ", () => {
    const timed = runs([
      [100, 140, 140],
      [100, 140, 141]
    ]);
    expect(summarizePaired("s", timed.slice(0, -1), 10, 2, 0).verdict).toBe("failed");
    expect(summarizePaired("s", timed, 10, 2, 1).verdict).toBe("failed");
    timed[1].workload = "different tests";
    expect(summarizePaired("s", timed, 10, 2, 0).verdict).toBe("failed");
  });

  it("accepts the same known failure in each paired run", () => {
    const timed = runs([
      [100, 99, 101],
      [102, 101, 102]
    ]).map((run) => ({
      ...run,
      acceptedFailures: ["Notification on command > it should update offsets notifications"]
    }));
    const summary = summarizePaired("s", timed, 10);
    expect(summary.verdict).toBe("within noise");
  });

  it("fails when only one paired run has an accepted failure", () => {
    const timed = runs([
      [100, 99, 101],
      [102, 101, 102]
    ]).map((run) => ({
      ...run,
      acceptedFailures: ["known failure"]
    }));
    timed[3]!.acceptedFailures = [];
    const summary = summarizePaired("s", timed, 10);
    expect(summary.verdict).toBe("failed");
  });


  it("calls a ratio noise when the A/A moves as much or a round disagrees", () => {
    expect(
      summarizePaired(
        "s",
        runs([
          [100, 115, 100],
          [100, 115, 135]
        ]),
        10
      ).verdict
    ).toBe("within noise");
    expect(
      summarizePaired(
        "s",
        runs([
          [100, 130, 130],
          [100, 95, 95],
          [100, 120, 120]
        ]),
        10
      ).verdict
    ).toBe("within noise");
  });

  it("judges peak memory on its own, and keeps realmPool runs apart from the project pool", () => {
    const timed = runs([
      [100, 85, 85],
      [102, 86, 87],
      [98, 84, 84]
    ]).map((run) => ({ ...run, peakPssMB: run.variant === "base" ? 500 : 500 }));
    const summary = summarizePaired("s", timed, 10);
    expect(summary.pool).toBe("project");
    expect(summary.verdict).toBe("faster");
    expect(summary.memory.verdict).toBe("within noise");
    expect(summary.memory.medianMB.head).toBe(500);
    const realm = timed.map((run) => ({
      ...run,
      pool: "realm" as const,
      wallMs: run.wallMs! * 2,
      peakPssMB: run.variant === "base" ? 400 : 480
    }));
    const both = [...timed, ...realm];
    expect(summarizePaired("s", both, 10).verdict).toBe("faster");
    const realmSummary = summarizePaired("s", both, 10, undefined, undefined, "realm");
    expect(realmSummary.medianMs.base).toBe(200);
    expect(realmSummary.memory.verdict).toBe("slower");
    expect(realmSummary.memory.ratio.median).toBeCloseTo(1.2, 5);
  });

  it("fails the memory verdict, not the wall-time one, when memory wasn't read", () => {
    const summary = summarizePaired(
      "s",
      runs([
        [100, 85, 85],
        [102, 86, 87]
      ]),
      10
    );
    expect(summary.verdict).toBe("faster");
    expect(summary.memory.verdict).toBe("failed");
  });
});
