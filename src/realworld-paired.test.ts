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
});
