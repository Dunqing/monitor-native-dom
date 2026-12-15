import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse, readPlan, rotated, suitePlan, suiteSides } from "./benchmark.js";
import { dashboardRun } from "./benchmark-dashboard.js";
import { withRealmPool } from "./benchmark-pool.js";
import { markdown, median, summarize } from "./benchmark-summary.js";
import { jsdomVmVitestEnvironment, suites } from "./realworld-suites.js";

describe("benchmark", () => {
  it("overrides a browser project's threads pool and rejects a later override", async () => {
    const dir = mkdtempSync(join(tmpdir(), "benchmark-"));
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
    const dir = mkdtempSync(join(tmpdir(), "benchmark-"));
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
      expect(args).toContainEqual(
        expect.stringMatching(/^--skip-tests=.*benchmark-skip-tests\.json$/)
      );
      expect(args).toContain("--runner-arg=--no-cache");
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

  it.each(["reka-ui-core", "ariakit", "directus", "element-web", "mattermost"])(
    "defers only the profiling passes for %s",
    (name) => {
      const full = schedule(name);
      expect(full.sides.some(({ ownCostRuns }) => ownCostRuns > 0)).toBe(true);
      expect(schedule(name, "--skip-deferred-profiles")).toEqual({
        ...full,
        sides: full.sides.map((side) => ({ ...side, ownCostRuns: 0 }))
      });
    }
  );

  it("leaves the smaller suites' profiles and n8n's timing-only plan alone", () => {
    for (const name of ["tanstack-react-query", "n8n"]) {
      expect(schedule(name, "--skip-deferred-profiles")).toEqual(schedule(name));
    }
  });

  it("does not add Vitest pools to Jest or unsupported DOMs to a suite", () => {
    const jest = schedule("mattermost", "--vm-forks");
    expect(jest.sides.map((item) => item.side)).toEqual(["main", "jsdom", "aa"]);
    for (const side of jest.sides) expect(side.args).not.toContain("--runner-arg=--no-cache");
    expect(schedule("n8n").warmup).toBe(false);
    expect(() => schedule("vueuse", "--rounds=0")).toThrow(/rounds/);
  });
});

describe("benchmark-summary", () => {
  function fixture(browser = false, runner = "vitest") {
    const dir = mkdtempSync(join(tmpdir(), "benchmark-"));
    const name = browser ? "preact" : runner === "jest" ? "mantine" : "tanstack-react-query";
    const entry = `${browser ? "browser" : "suite"}-${name}`;
    const sides = (
      browser
        ? ["main", "aa", "realm", "chromium"]
        : runner === "jest"
          ? ["main", "aa", "happy-dom"]
          : ["main", "aa", "realm", "happy-dom", "vm-native-dom", "vm-happy-dom"]
    ).map((side) => ({
      side,
      dom: side === "chromium" ? side : side.endsWith("happy-dom") ? "happy-dom" : "native-dom",
      ownCostRuns: browser ? 0 : 1
    }));
    const path = (file: string) => join(dir, `${entry}-${file}.json`);
    const save = (file: string, data: unknown) => writeFileSync(path(file), JSON.stringify(data));
    const omit = (file: string, key: string) => {
      const data = JSON.parse(readFileSync(path(file), "utf8"));
      delete data[key];
      save(file, data);
    };
    const plan = (rounds: number) =>
      save("plan", { runner, rounds, warmup: true, separateProfiles: true, sides });
    const write = (side: string, round: number, overrides = {}, profile = {}) => {
      const { dom } = sides.find((item) => item.side === side)!;
      const pool =
        side === "realm"
          ? "native-dom-vm-forks"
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
        workload: runner === "jest" ? undefined : { digest: "abc", count: 10, pools: [pool] },
        peakPssMB: wallMs / 10,
        ...overrides
      };
      const source = {
        checkouts: { [name]: { commit: "project" } },
        nativeBinding:
          side === "chromium"
            ? undefined
            : {
                commit: "build",
                profile: "release",
                bytes: 1024,
                features: ["stylo"],
                dirty: false
              }
      };
      save(
        `${side}-${round}`,
        browser
          ? { ...source, runs: [{ mode: dom, ...run }] }
          : {
              ...source,
              results: [{ dom, environmentMs: runner === "jest" ? undefined : wallMs / 10, ...run }]
            }
      );
      if (round && !browser)
        save(`${side}-${round}-profile`, {
          ...source,
          results: [],
          ownCost: {
            runs: [
              {
                dom,
                workload: run.workload,
                domCpuMs: wallMs / 20,
                environmentCpuMs: runner === "jest" ? wallMs / 10 : 0,
                ...profile
              }
            ]
          }
        });
    };
    plan(2);
    for (const { side } of sides) for (const round of [0, 1, 2]) write(side, round);
    const row = (label: string) =>
      markdown(summarize(dir))
        .split("\n")
        .filter((line) => line.includes(`(${label}) |`))
        .join("\n");
    return { dir, plan, write, row, path, omit };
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
    expect(row("forks")).toContain("2.00 s | 4.00 s | 2.00x | OK");
    expect(row("forks")).toContain("10 / 10 | 1.00–3.00 / 2.00–6.00");
    expect(row("forks")).toContain("10.0%, 10.0%");
    expect(row("realmPool")).toContain("4.00x");
    expect(row("realmPool")).not.toContain("10.0%");
  });

  it("shows each finished project independently and keeps its results in the final summary", () => {
    const suite = summarize(fixture().dir);
    const browser = summarize(fixture(true).dir);
    const report = markdown(suite, "build");
    const combined = markdown([...suite, ...browser], "build");
    expect(report).toContain("## tanstack-react-query · suite");
    expect(combined).toContain("## Benchmarks");
    expect(combined).toContain("preact (realmPool) | chromium");
    const [overview, details] = report.split("<details>");
    expect(overview).toContain("2.00 s | 4.00 s | 2.00x | OK");
    expect(overview).not.toContain("Peak PSS");
    expect(details).toContain("Peak PSS");
    for (const line of report.split("\n").filter((line) => line.startsWith("| "))) {
      expect(combined).toContain(line);
    }
  });

  it("publishes only planned public measurements with the same validity as Actions", () => {
    const { dir, write } = fixture(true);
    write("realm", 2, { exitCode: 1 });
    const suite = summarize(fixture().dir);
    const browser = summarize(dir);
    const result = dashboardRun(
      [...suite, ...browser],
      [
        { id: "browser-preact", name: "preact", kind: "browser" },
        { id: "browser-bootstrap", name: "bootstrap", kind: "browser" }
      ],
      {
        id: 1,
        number: 1,
        attempt: 1,
        publishedAt: "2026-12-14T20:00:00Z",
        full: false,
        nativeCommit: "build"
      }
    );
    expect(result.projects).toEqual([
      { name: "preact", kind: "browser", reported: true },
      { name: "bootstrap", kind: "browser", reported: false }
    ]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      pool: "threads",
      native: { wallMs: 2000 },
      reasons: []
    });
    expect(result.rows[1].reasons).toContain("failed tests/run");
    expect(Object.keys(result.rows[0].native!).sort()).toEqual([
      "ownCostMs",
      "passed",
      "peakPssMB",
      "wallMs",
      "wallRangeMs"
    ]);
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

  it("omits deferred CPU metrics without changing timing or its historical match", () => {
    const { dir, path } = fixture();
    const planFile = path("plan");
    const plan = JSON.parse(readFileSync(planFile, "utf8"));
    plan.environment = "linux-runner";
    const matrix = [
      {
        id: "suite-tanstack-react-query",
        name: "tanstack-react-query",
        kind: "suite" as const,
        setupKey: "pin"
      }
    ];
    const meta = {
      id: 1,
      number: 1,
      attempt: 1,
      full: false,
      nativeCommit: "build",
      publishedAt: "2026-12-15T00:00:00Z"
    };
    const writePlan = () => writeFileSync(planFile, JSON.stringify(plan));
    writePlan();
    const full = dashboardRun(summarize(dir), matrix, meta).rows.find(
      ({ group }) => group === "main"
    )!;
    for (const side of plan.sides) side.ownCostRuns = 0;
    writePlan();
    const light = dashboardRun(summarize(dir), matrix, meta).rows.find(
      ({ group }) => group === "main"
    )!;
    expect(full.native?.ownCostMs).toBe(300);
    expect(full.history?.key).toBeDefined();
    expect(light.native).toMatchObject({
      wallMs: full.native?.wallMs,
      peakPssMB: full.native?.peakPssMB
    });
    expect(light.history).toEqual(full.history);
    expect(light.native?.ownCostMs).toBeUndefined();
    expect(light.invalidProfile).toBe(false);
    expect(light.reasons).toEqual([]);
  });

  it("discards a failed profile without losing the independent wall comparison", () => {
    const { write, row } = fixture();
    write("main", 1, {}, { failed: true });
    expect(row("forks")).toContain("2.00x | invalid CPU profile");
    expect(row("forks")).toContain("– / 0.60 s | –");
    expect(row("forks")).toContain("invalid CPU profile");
  });

  it("requires every Vitest setup measurement, even when profile setup CPU is zero", () => {
    const { write, row } = fixture();
    for (const round of [1, 2]) {
      write("main", round, { environmentMs: undefined });
      expect(row("forks")).toContain("2.00x | invalid CPU profile");
      expect(row("forks")).toContain("– / 0.60 s | –");
    }
    expect(fixture(false, "jest").row("jest")).toContain("0.30 s / 0.60 s | 2.00x");
  });

  it("requires the managed pool for DOM projects but allows separate Node projects", () => {
    const { write, row } = fixture();
    const workload = { digest: "abc", count: 10, pools: ["forks"] };
    for (const round of [0, 1, 2]) write("realm", round, { workload });
    expect(row("realmPool")).toContain("pool mismatch");
    expect(row("realmPool")).not.toContain("4.00x");
    const mixed = {
      ...workload,
      pools: ["forks", "native-dom-vm-forks"],
      domPools: ["native-dom-vm-forks"]
    };
    for (const round of [0, 1, 2]) write("realm", round, { workload: mixed });
    expect(row("realmPool")).toContain("4.00x");
    write("realm", 2, { workload: mixed }, { workload });
    expect(row("realmPool")).toContain("invalid CPU profile");
    write("realm", 2, { workload: { ...mixed, domPools: ["forks"] } });
    expect(row("realmPool")).toContain("pool mismatch");
  });

  it("checks revisions on every sample, including A/A, warmups and profiles", () => {
    const { omit, row } = fixture();
    omit("aa-1", "nativeBinding");
    expect(row("forks")).not.toContain("10.0%");
    omit("main-1-profile", "checkouts");
    expect(row("forks")).toContain("invalid CPU profile");
    omit("main-1", "nativeBinding");
    omit("main-0", "checkouts");
    expect(row("forks")).toContain("missing checkout");
    expect(row("forks")).toContain("missing build");
    expect(row("forks")).not.toContain("2.00x");
    expect(row("realmPool")).toContain("4.00x");
  });

  it("keeps unaffected comparisons when a timed, profile or plan artifact is truncated", () => {
    const { dir, path, row } = fixture();
    writeFileSync(path("aa-1"), "{");
    expect(row("forks")).not.toContain("10.0%");
    expect(row("forks")).toContain("2.00x");
    writeFileSync(path("main-2-profile"), "{");
    expect(row("forks")).toContain("invalid CPU profile");
    writeFileSync(path("realm-1"), "{");
    expect(row("realmPool")).toContain("incomplete rounds");
    writeFileSync(join(dir, "browser-other-plan.json"), "{");
    expect(markdown(summarize(dir))).toContain("browser-other-plan.json");
    expect(row("vmForks")).toContain("2.00x");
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
