import { expect, it } from "vitest";
import { controlNoise } from "./benchmark-dashboard.js";

it("uses the largest matched-round A/A change and requires repeated measurements", () => {
  expect(controlNoise([10, 200], [11, 180])).toBeCloseTo(Math.abs(Math.log(0.9)));
  expect(controlNoise([10], [10])).toBeUndefined();
  expect(controlNoise([10, 10], [10])).toBeUndefined();
  expect(controlNoise([10, 10], [10, 0])).toBeUndefined();
});
