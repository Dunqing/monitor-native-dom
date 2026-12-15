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
