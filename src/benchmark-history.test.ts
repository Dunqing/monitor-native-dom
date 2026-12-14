import { expect, it } from "vitest";
import { controlNoise } from "./benchmark-dashboard.js";

it("uses the largest matched-round A/A change and requires repeated measurements", () => {
  expect(controlNoise([10, 200], [11, 180])).toBeCloseTo(Math.abs(Math.log(0.9)));
  expect(controlNoise([10], [10])).toBeUndefined();
  expect(controlNoise([10, 10], [10])).toBeUndefined();
  expect(controlNoise([10, 10], [10, 0])).toBeUndefined();
});

it("shows the newest matching baseline only when the change exceeds both A/A controls", async () => {
  const { historicalChange } = await import(
    new URL("../dashboard/dashboard.js", import.meta.url).href
  );
  const row = { native: { wallMs: 120 }, history: { key: "same", wallMs: 0.04 } };
  const run = { number: 5, nativeCommit: "head" };
  const earlier = (
    number: number,
    key: string,
    wallMs: number,
    noise: number,
    commit = "base"
  ) => ({
    number,
    nativeCommit: commit,
    rows: [{ native: { wallMs }, history: { key, wallMs: noise } }]
  });
  const runs = [
    earlier(4, "wrong pin", 10, 0),
    earlier(3, "same", 70, 0, "head"),
    earlier(1, "same", 70, 0),
    earlier(2, "same", 100, 0.02)
  ];
  expect(historicalChange(row, "wallMs", run, runs).number).toBe(2);
  expect(historicalChange(row, "wallMs", run, runs).percent).toBeCloseTo(20);
  expect(
    historicalChange(row, "wallMs", run, [...runs, earlier(4, "same", 100, 0.2)])
  ).toBeUndefined();
  expect(historicalChange(row, "ownCostMs", run, runs)).toBeUndefined();
});
