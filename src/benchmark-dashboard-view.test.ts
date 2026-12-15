import { expect, it } from "vitest";

const { verdict, verdictText, projectRows, referencesIn, headline, typicalText } = await import(
  new URL("../dashboard/dashboard.js", import.meta.url).href
);

const measure = (wallMs: number, range: [number, number], passed = 10, peakPssMB = 100) => ({
  wallMs,
  wallRangeMs: range,
  peakPssMB,
  passed
});
const pair = (
  project: string,
  reference: string,
  native: object,
  other: object,
  reasons: string[] = [],
  extra: object = {}
) => ({
  group: "main",
  project,
  pool: "forks",
  reference,
  rounds: 5,
  native,
  other,
  reasons,
  invalidProfile: false,
  ...extra
});

// Shapes taken from the 2026-12-15 full-matrix run (#11).
const solidNative = measure(2517.7, [2488.7, 2625.1], 259, 517.9);
const svelteNative = measure(23210, [22920, 23500], 8453);
const rows = [
  pair(
    "tanstack-solid-query",
    "happy-dom",
    solidNative,
    measure(3244, [3045.4, 3275.4], 259, 492.3)
  ),
  pair("tanstack-solid-query", "jsdom", solidNative, measure(4470, [4260, 4610], 259)),
  pair("svelte", "happy-dom", svelteNative, measure(23110, [22820, 23410], 8450), [
    "warmup failed",
    "failed tests/run",
    "different tests"
  ]),
  pair("svelte", "jsdom", svelteNative, measure(27080, [26980, 27190], 8453)),
  pair(
    "react-hook-form",
    "happy-dom",
    measure(10250, [9920, 10350]),
    measure(10380, [10150, 10460])
  ),
  {
    ...pair(
      "bootstrap",
      "chromium",
      measure(13130, [12910, 13340]),
      measure(16600, [16410, 16790])
    ),
    group: "browser",
    pool: "threads"
  },
  {
    ...pair(
      "bootstrap",
      "chromium",
      measure(11700, [11500, 11900]),
      measure(16600, [16410, 16790])
    ),
    group: "browser",
    pool: "realmPool"
  }
];

it("puts native-dom and every reference for a project in one row", () => {
  const projects = projectRows(rows, "main");
  expect(projects.map(({ project }: { project: string }) => project)).toEqual([
    "tanstack-solid-query",
    "svelte",
    "react-hook-form"
  ]);
  expect(Object.keys(projects[0].pairs)).toEqual(["happy-dom", "jsdom"]);
  expect(referencesIn(projects)).toEqual(["happy-dom", "jsdom"]);
  expect(projectRows(rows, "browser")).toHaveLength(1);
  expect(projectRows(rows, "browser")[0].pool).toBe("threads");
  expect(projectRows(rows, "browser-realm")[0].pool).toBe("realmPool");
});

it("says who wins, and treats small or overlapping differences as even", () => {
  const [solidHappy, , , , rhf] = rows;
  expect(verdictText(verdict(solidHappy, "wallMs"), "happy-dom", "wallMs")).toBe(
    "happy-dom 1.29× slower"
  );
  expect(verdict(solidHappy, "peakPssMB").kind).toBe("loss");
  expect(verdictText(verdict(solidHappy, "peakPssMB"), "happy-dom", "peakPssMB")).toBe(
    "happy-dom 1.05× less memory"
  );
  expect(verdict(rhf, "wallMs").kind).toBe("even");
  const overlapping = pair("x", "jsdom", measure(100, [90, 130]), measure(120, [115, 125]));
  expect(verdict(overlapping, "wallMs")).toMatchObject({ kind: "even", overlap: true });
  expect(verdict(overlapping, "peakPssMB").kind).toBe("even");
});

it("flags non-comparable pairs with readable reasons instead of a ratio", () => {
  const result = verdict(rows[2], "wallMs");
  expect(result.kind).toBe("invalid");
  expect(result.ratio).toBeUndefined();
  expect(result.reasons).toEqual([
    "tests failed",
    "sides ran different tests (8,453 vs 8,450 passed)"
  ]);
  const profile = { ...rows[0], invalidProfile: true };
  expect(verdict(profile, "ownCostMs").kind).toBe("invalid");
  expect(verdict(profile, "wallMs").kind).toBe("win");
  expect(verdict(undefined, "wallMs").kind).toBe("missing");
});

it("summarizes only comparable pairs in the headline", () => {
  const projects = projectRows(rows, "main");
  const happy = headline(projects, "happy-dom", "wallMs");
  expect(happy).toMatchObject({ win: 1, even: 1, loss: 0, invalid: 1, comparable: 2 });
  expect(typicalText(happy.typical, "wallMs")).toMatch(/^typically 1\.1\d× faster$/);
  const jsdom = headline(projects, "jsdom", "wallMs");
  expect(jsdom).toMatchObject({ win: 2, comparable: 2, invalid: 0 });
  expect(typicalText(0.8, "wallMs")).toBe("typically 1.25× slower");
  expect(typicalText(1.02, "peakPssMB")).toBe("typically about even (1.02×)");
});

it("fits the speedup chart's log scale to the comparable ratios", async () => {
  const { ratioScale } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);
  const scale = ratioScale([1.2, 1.5, 2.19]);
  expect(scale.low).toBeLessThan(0.8);
  expect(scale.high).toBeGreaterThan(2.19);
  expect(scale.ticks).toContain(1);
  expect(scale.position(1.5) - scale.position(1.2)).toBeGreaterThan(10);
  // Reciprocals sit the same distance from parity, and off-scale values are clamped.
  const even = ratioScale([0.5, 2]);
  expect(even.position(2) - even.position(1)).toBeCloseTo(even.position(1) - even.position(0.5));
  expect(scale.position(800)).toBe(100);
  expect(ratioScale([1.2, 1.5, 2.19], 18).ticks.length).toBeLessThan(scale.ticks.length);
});
