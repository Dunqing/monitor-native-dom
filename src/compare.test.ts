import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse, readPlan, rotated, suitePlan, suiteSides } from "./compare.js";
import { withRealmPool } from "./compare-pool.js";
import { markdown, median, summarize } from "./compare-summary.js";
import { jsdomVmVitestEnvironment, suites } from "./realworld-suites.js";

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

describe("suite schedule", () => {
  const schedule = (suite: string, ...extra: string[]) =>
    suiteSides(parse([`--suite=${suite}`, "--main=/main", "--aa=/aa", "--out=/out", ...extra]));

  it("rotates individual environments with common filters and separate caches", () => {
    const { sides, rounds, warmup } = schedule("reka-ui-core", "--vm-forks");
    expect(rounds).toBe(5);
    expect(warmup).toBe(true);
    expect(sides.map((item) => item.side)).toEqual([
      "main",
      "happy-dom",
      "jsdom",
      "aa",
      "realm",
      "vm-native-dom",
      "vm-happy-dom",
      "vm-jsdom"
    ]);
    const caches = new Set<string>();
    for (const { side, dom, args } of sides) {
      expect(args).toContain(`--dom=${dom}`);
      expect(args).toContain("--known-failures-for=native-dom,happy-dom,jsdom");
      expect(args.includes("--pool=vmForks")).toBe(side.startsWith("vm-"));
      expect(args.includes("--env=ND_COMPARE_POOL=realm")).toBe(side === "realm");
      const cache = args.find((arg) => arg.startsWith("--runner-arg=--fsModuleCachePath="));
      expect(cache).toBeDefined();
      caches.add(cache!);
    }
    expect(caches.size).toBe(sides.length);
    expect(existsSync(jsdomVmVitestEnvironment)).toBe(true);
    expect(schedule("reka-ui-core").sides).toHaveLength(5);
  });

  it("does not add Vitest pools to Jest or unsupported DOMs to a suite", () => {
    const jest = schedule("mattermost", "--vm-forks");
    expect(jest.sides.map((item) => item.side)).toEqual(["main", "jsdom", "aa"]);
    expect(schedule("n8n").warmup).toBe(false);
    expect(() => schedule("vueuse", "--rounds=0")).toThrow(/rounds/);
  });
});

describe("compare-summary", () => {
  function fixture(browser = false) {
    const dir = mkdtempSync(join(tmpdir(), "compare-"));
    const entry = browser ? "browser-preact" : "suite-tanstack-react-query";
    const sides = (
      browser
        ? ["main", "aa", "realm", "chromium"]
        : ["main", "aa", "realm", "happy-dom", "vm-native-dom", "vm-happy-dom"]
    ).map((side) => ({
      side,
      dom: side === "chromium" ? side : side.endsWith("happy-dom") ? "happy-dom" : "native-dom",
      ownCostRuns: browser ? 0 : 1
    }));
    const save = (file: string, data: unknown) =>
      writeFileSync(join(dir, `${entry}-${file}.json`), JSON.stringify(data));
    const plan = (rounds: number) =>
      save("plan", { runner: "vitest", rounds, warmup: true, sides });
    const write = (side: string, round: number, overrides = {}, profile = {}) => {
      const { dom } = sides.find((item) => item.side === side)!;
      const pool =
        side === "realm"
          ? "managed"
          : side.startsWith("vm-")
            ? "vmForks"
            : browser
              ? "threads"
              : "forks";
      const scale = dom !== "native-dom" ? 2 : side === "aa" ? 1.1 : side === "realm" ? 0.5 : 1;
      const wallMs = [99000, 1000, 3000][round] * scale;
      const run = {
        wallMs,
        exitCode: 0,
        tests: { passed: 10, total: 10, failed: 0, skipped: 0, todo: 0 },
        workload: { digest: "abc", count: 10, pools: [pool] },
        peakPssMB: wallMs / 10,
        ...overrides
      };
      save(
        `${side}-${round}`,
        browser
          ? { runs: [{ mode: dom, ...run }] }
          : {
              results: [{ dom, environmentMs: wallMs / 10, ...run }],
              ownCost: {
                runs: [{ dom, workload: run.workload, domCpuMs: wallMs / 20, ...profile }]
              }
            }
      );
    };
    plan(2);
    for (const { side } of sides) for (const round of [0, 1, 2]) write(side, round);
    const row = (label: string) =>
      markdown(summarize(dir))
        .split("\n")
        .find((line) => line.includes(`(${label}) |`))!;
    return { dir, plan, write, row };
  }

  it("reports medians, spread, profile costs and baseline-only A/A without warmups", () => {
    const { dir, row } = fixture();
    expect(summarize(dir)[0].sides.main["native-dom"]).toMatchObject({
      wallMs: 2000,
      wallRangeMs: [1000, 3000],
      peakPssMB: 200,
      ownCostMs: 300,
      rounds: 2
    });
    expect(row("forks")).toContain("2.00 s [1.00–3.00] | 4.00 s [2.00–6.00] | 2.00x");
    expect(row("forks")).toContain("10.0%, 10.0% | OK");
    expect(row("realmPool")).toContain("4.00x");
    expect(row("realmPool")).not.toContain("10.0%");
  });

  it("withholds speedups when both sides lack the final round", () => {
    const { plan, row } = fixture();
    plan(3);
    expect(row("forks")).toContain("incomplete rounds");
    expect(row("forks")).not.toMatch(/\d\.\d\dx/);
  });

  it("rejects failures and different test identities despite identical pass counts", () => {
    const { write, row } = fixture(true);
    write("realm", 2, { exitCode: 1 });
    expect(row("threads")).toContain("2.00x");
    expect(row("realmPool")).not.toContain("4.00x");
    for (const round of [0, 1, 2])
      write("chromium", round, { workload: { digest: "other", count: 10, pools: ["forks"] } });
    expect(row("threads")).toContain("different tests");
    expect(row("threads")).not.toContain("2.00x");
  });

  it("compares vmForks to vmForks only, rejecting wrong pools and failed warmups", () => {
    const { write, row } = fixture();
    write("happy-dom", 0, { exitCode: 1 });
    expect(row("vmForks")).toContain("2.00x");
    expect(row("forks")).toContain("warmup failed");
    write("vm-happy-dom", 2, { workload: { digest: "abc", count: 10, pools: ["forks"] } });
    expect(row("vmForks")).toContain("pool mismatch");
    expect(row("vmForks")).not.toContain("2.00x");
  });

  it("discards a failed profile without losing the independent wall comparison", () => {
    const { write, row } = fixture();
    write("main", 1, {}, { failed: true });
    expect(row("forks")).toContain("2.00x | – / 0.60 s | –");
    expect(row("forks")).toContain("invalid CPU profile");
  });

  it("does not report a ratio if the workload digest is missing or a test was skipped", () => {
    const { write, row } = fixture();
    write("main", 1, { workload: undefined });
    expect(row("forks")).toContain("unverified tests");
    write("happy-dom", 2, { tests: { passed: 9, failed: 0, total: 10, skipped: 1, todo: 0 } });
    expect(row("realmPool")).toContain("tests changed");
    expect(row("realmPool")).not.toContain("4.00x");
  });

  it("takes the middle of an even count as the mean of the two", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });
});
