import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readPlan, rotated, suitePlan } from "./compare.js";
import { withRealmPool } from "./compare-pool.js";
import { markdown, median, summarize } from "./compare-summary.js";
import { suites } from "./realworld-suites.js";

describe("compare", () => {
  it("overrides a browser project's threads pool and rejects a later override", async () => {
    const dir = mkdtempSync(join(tmpdir(), "compare-"));
    const entry = join(dir, "browser.mjs");
    writeFileSync(entry, 'export const realmPool = () => ({ name: "managed" });');
    vi.stubEnv("ND_BROWSER_PACKAGE", entry);
    try {
      const config = await withRealmPool({ test: { pool: "threads" } }, entry)({});
      expect(config.test?.pool).toEqual({ name: "managed" });
      const guard = config.plugins!.at(-1) as { configureVitest: (input: unknown) => void };
      expect(() => guard.configureVitest({ project: { config: { pool: "threads" } } })).toThrow(
        /Expected managed/
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("changes only the DOM projects in a mixed suite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "compare-"));
    const entry = join(dir, "index.js");
    writeFileSync(
      join(dir, "config.js"),
      'export const realmPool = () => ({ name: "managed" }); export const nativeDom = () => ({});'
    );
    const projects = [
      { test: { environment: entry, pool: "threads" } },
      { test: { environment: "node", pool: "forks" } }
    ];
    await withRealmPool(async () => ({ test: { projects } }), entry)({});
    expect(projects.map((project) => project.test.pool)).toEqual([{ name: "managed" }, "forks"]);
  });

  it("rotates the sides so each goes first in turn", () => {
    expect(rotated(["main", "aa"], 1)).toEqual(["main", "aa"]);
    expect(rotated(["main", "aa"], 2)).toEqual(["aa", "main"]);
    expect(rotated(["a", "b", "c"], 3)).toEqual(["c", "a", "b"]);
  });

  it("plans every suite that runs on more than one DOM", () => {
    const plan = readPlan();
    for (const suite of suites) {
      const doms = ["native-dom", "happy-dom", "jsdom"].filter(
        (dom) => suite.commands[dom as never]
      );
      expect(Boolean(suitePlan(plan, suite.name)), suite.name).toBe(doms.length > 1);
    }
    expect(suitePlan(plan, "n8n")).toMatchObject({ rounds: 1, ownCostRuns: 0 });
  });
});

describe("compare-summary", () => {
  it("keeps realm timings, pass counts and failures separate from the threads control", () => {
    const dir = mkdtempSync(join(tmpdir(), "compare-"));
    for (const [side, wallMs, passed, exitCode] of [
      ["main", 2000, 10, 0],
      ["aa", 2200, 10, 0],
      ["chromium", 1500, 11, 0],
      ["realm", 1000, 9, 1]
    ] as const) {
      const mode = side === "chromium" ? "chromium" : "native-dom";
      writeFileSync(
        join(dir, `browser-preact-${side}-1.json`),
        JSON.stringify({ runs: [{ mode, wallMs, exitCode, tests: { passed } }] })
      );
    }
    const table = markdown(summarize(dir));
    expect(table).toContain(
      "| preact (threads) | 10 / 11 | 2.0 s | 1.5 s | 0.75x | – / – | 10.0%, – | 0 |"
    );
    expect(table).toContain(
      "| preact (realmPool) | 9 / 11 | 1.0 s | 1.5 s | 1.50x | – / – | – | 1 |"
    );
  });

  it("takes medians over the timed rounds and leaves the warmup out", () => {
    const dir = mkdtempSync(join(tmpdir(), "compare-"));
    const report = (wall: number, pss: number, env: number, dom: number) => ({
      nativeBinding: { commit: "abc", md5: "m" },
      results: [
        {
          dom: "native-dom",
          wallMs: wall,
          exitCode: 0,
          peakPssMB: pss,
          environmentMs: env,
          tests: { passed: 10, total: 10 }
        },
        {
          dom: "happy-dom",
          wallMs: wall * 2,
          exitCode: 0,
          peakPssMB: pss * 2,
          environmentMs: env * 2
        }
      ],
      ownCost: {
        runs: [
          { dom: "native-dom", domCpuMs: dom },
          { dom: "happy-dom", domCpuMs: dom * 3 }
        ]
      }
    });
    writeFileSync(join(dir, "suite-vueuse-main-0.json"), JSON.stringify(report(99_000, 9, 9, 9)));
    writeFileSync(
      join(dir, "suite-vueuse-main-1.json"),
      JSON.stringify(report(1000, 100, 100, 50))
    );
    writeFileSync(
      join(dir, "suite-vueuse-main-2.json"),
      JSON.stringify(report(3000, 300, 300, 150))
    );
    writeFileSync(
      join(dir, "suite-vueuse-aa-1.json"),
      JSON.stringify({
        results: [{ dom: "native-dom", wallMs: 2200, exitCode: 0, peakPssMB: 200 }]
      })
    );
    const [entry] = summarize(dir);
    expect(entry!.sides.main!["native-dom"]).toMatchObject({
      wallMs: 2000,
      peakPssMB: 200,
      ownCostMs: 300,
      rounds: 2
    });
    expect(entry!.sides.main!["happy-dom"]).toMatchObject({ wallMs: 4000, ownCostMs: 700 });
    const table = markdown([entry!], "0123456789");
    expect(table).toContain(
      "| vueuse | 0.3 s | 2.33x | – | 2.0 s | 2.00x | – | 200 / 400 / – | 10.0%, 0.0% | 0 |"
    );
  });

  it("takes the middle of an even count as the mean of the two", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });
});
