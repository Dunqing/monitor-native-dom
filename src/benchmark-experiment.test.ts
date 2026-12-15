import { describe, expect, it } from "vitest";
import { experiment } from "./benchmark-experiment.js";
import { summarizePaired, type PairedRun } from "./realworld-paired.js";

const { updateFeed, updateExperiments } = await import(
  new URL("../scripts/update-benchmark-feed.mjs", import.meta.url).href
);

const runs = (suite: string, pool: "project" | "realm", head: number): PairedRun[] =>
  [1, 2, 3].flatMap((round) =>
    (
      [
        ["base", 100],
        ["head", head],
        ["aa", head]
      ] as const
    ).map(([variant, wallMs]) => ({
      suite,
      pool,
      variant,
      round,
      warmup: false,
      exitCode: 0,
      workload: "same tests",
      wallMs: wallMs + round,
      peakPssMB: 400
    }))
  );
const metadata = {
  id: 77,
  number: 7,
  attempt: 1,
  publishedAt: "2026-12-16T02:00:00.000Z",
  head: { ref: "perf/style-cache", commit: "b".repeat(40) },
  base: { ref: "main", commit: "a".repeat(40) }
};

describe("experiments", () => {
  it("keeps the measurements and verdicts, not the paired report's paths or fingerprints", () => {
    const all = [...runs("vueuse", "project", 95), ...runs("vueuse", "realm", 80)];
    const report = {
      base: "/home/runner/.native-dom-install-base",
      head: "/home/runner/.native-dom-install",
      threshold: 10,
      summaries: [
        summarizePaired("vueuse", all, 10),
        summarizePaired("vueuse", all, 10, undefined, undefined, "realm")
      ],
      runs: all
    };
    const result = experiment(
      [report],
      [
        { kind: "suite", name: "vueuse" },
        { kind: "suite", name: "tiptap" }
      ],
      metadata
    );
    expect(result.projects).toEqual([
      { name: "vueuse", reported: true },
      { name: "tiptap", reported: false }
    ]);
    expect(result.rows.map((row) => [row.pool, row.wall.verdict, row.memory.verdict])).toEqual([
      ["project", "within noise", "within noise"],
      ["realm", "faster", "within noise"]
    ]);
    expect(JSON.stringify(result)).not.toMatch(/install|same tests/);
  });

  it("lists experiments apart from runs, and keeps them when a run publishes", () => {
    const run = { id: 1, number: 1, attempt: 1, full: true, projects: [], rows: [] };
    const entry = experiment([], [], metadata);
    const withExperiment = updateExperiments({ version: 1, runs: [run] }, entry);
    expect(withExperiment.runs).toEqual([run]);
    expect(withExperiment.experiments).toEqual([entry]);
    const later = updateFeed(withExperiment, { ...run, id: 2, number: 2 });
    expect(later.experiments).toEqual([entry]);
    // An older attempt never replaces a newer one.
    const retried = updateExperiments(withExperiment, { ...entry, attempt: 2 });
    expect(updateExperiments(retried, entry)).toBe(retried);
  });
});

it("states an experiment's change from the medians it shows", async () => {
  const { experimentVerdict } = await import(
    new URL("../dashboard/experiments.js", import.meta.url).href
  );
  // Per-round ratios can point the other way when memory is noisy; the chip must match the MBs.
  const memory = {
    ratio: { median: 1.054, min: 0.8, max: 1.16 },
    aa: { median: 0.92, min: 0.79, max: 1.16 },
    verdict: "within noise",
    baseMB: 1412.6,
    headMB: 1289.2
  };
  expect(experimentVerdict(memory, "memory").text).toBe("≈ −8.7%");
  const wall = {
    ratio: { median: 0.86, min: 0.84, max: 0.88 },
    aa: { median: 1, min: 0.99, max: 1.01 },
    verdict: "faster",
    baseMs: 10_000,
    headMs: 8_800
  };
  expect(experimentVerdict(wall, "wall").text).toBe("▲ 12% faster");
  const { baseMs, headMs, ...old } = wall;
  expect(experimentVerdict(old, "wall").text).toBe("▲ 14% faster");
});
