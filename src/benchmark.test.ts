import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  deadlineOf,
  failsJob,
  projectedEnd,
  runLimit,
  nativeOnlyFailures,
  sameTest,
  parse,
  stopsJob,
  readPlan,
  rotated,
  roundFailedTests,
  saveProfilesArgs,
  suitePlan,
  suiteSides
} from "./benchmark.js";
import { dashboardRun } from "./benchmark-dashboard.js";
import { browserProjects } from "./ci-matrix.js";
import { mergeParts } from "./benchmark-merge.js";
import { withRealmPool } from "./benchmark-pool.js";
import { comparisons, markdown, median, summarize } from "./benchmark-summary.js";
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
    // Both spread from one base project, as element-web's are, so they share its plugins.
    const plugins: unknown[] = [];
    const projects = [
      { plugins, test: { environment: entry, pool: "threads" } },
      { plugins, test: { environment: "node", pool: "forks" } }
    ];
    await withRealmPool(async () => ({ test: { projects } }), entry)({});
    expect(projects.map((project) => project.test.pool)).toEqual([{ name: "managed" }, "forks"]);
    expect(projects.map((project) => project.plugins.length)).toEqual([2, 0]);
  });

  it("rotates the sides so each goes first in turn", () => {
    expect(rotated(["main", "aa"], 1)).toEqual(["main", "aa"]);
    expect(rotated(["main", "aa"], 2)).toEqual(["aa", "main"]);
    expect(rotated(["a", "b", "c"], 3)).toEqual(["c", "a", "b"]);
  });

  it("stops the job only for a native-dom failure that Chromium doesn't share", () => {
    const native = (side: string, failedTests?: string[]) => ({
      side,
      dom: "native-dom",
      failedTests
    });
    const chromium = { side: "chromium", dom: "chromium", failedTests: ["a.test.ts > flaky"] };
    // Suites: any native-dom failure stops it; a reference DOM's doesn't.
    expect(stopsJob([native("main")])).toBe(true);
    expect(stopsJob([native("realm-aa")])).toBe(true);
    expect(stopsJob([{ side: "noisolate-jsdom", dom: "jsdom" }])).toBe(false);
    expect(stopsJob([native("vm-native-dom")])).toBe(false);
    expect(stopsJob([native("noisolate-native-dom")])).toBe(false);
    // Chromium's accepted failures still excuse native-dom failing the same test.
    const accepted = { failedTests: [], acceptedFailures: ["a.test.ts > flaky"] };
    expect(roundFailedTests("chromium", accepted)).toEqual(["a.test.ts > flaky"]);
    expect(roundFailedTests("native-dom", accepted)).toEqual([]);
    expect(
      stopsJob([
        native("main", ["a.test.ts > flaky"]),
        { side: "chromium", dom: "chromium", failedTests: roundFailedTests("chromium", accepted) }
      ])
    ).toBe(false);
    // Browser mode: Chromium's own failures in the same round don't count.
    expect(stopsJob([native("main", ["a.test.ts > flaky"]), chromium])).toBe(false);
    expect(stopsJob([native("aa", ["a.test.ts > flaky", "b.test.ts > gap"]), chromium])).toBe(true);
    expect(stopsJob([native("main", ["a.test.ts > flaky"])])).toBe(true);
    expect(stopsJob([chromium])).toBe(false);
    expect(
      nativeOnlyFailures([
        native("main", ["b.test.ts > gap", "a.test.ts > flaky"]),
        native("aa", ["b.test.ts > gap"]),
        chromium
      ])
    ).toEqual(["b.test.ts > gap"]);
    expect(nativeOnlyFailures([native("main")])).toEqual([]);
    // Chromium's own config can name files from a different root.
    expect(
      nativeOnlyFailures([
        native("main", ["components/a.spec.ts > A > b", "components/c.spec.ts > C > d"]),
        { side: "chromium", dom: "chromium", failedTests: ["src/components/a.spec.ts > A > b"] }
      ])
    ).toEqual(["components/c.spec.ts > C > d"]);
    expect(sameTest("src/x/a.spec.ts > t", "x/a.spec.ts > t")).toBe(true);
    expect(sameTest("src/xa.spec.ts > t", "a.spec.ts > t")).toBe(false);
    expect(sameTest("a.spec.ts > t", "a.spec.ts > u")).toBe(false);
    expect(nativeOnlyFailures([native("main", ["a.test.ts > flaky"]), chromium])).toBeUndefined();
  });

  it("fails the job for every side but the optional vm pools", () => {
    for (const side of [
      "main",
      "aa",
      "happy-dom",
      "jsdom",
      "chromium",
      "realm",
      "realm-aa",
      "noisolate-happy-dom",
      "noisolate-jsdom"
    ]) {
      expect(failsJob(side)).toBe(true);
    }
    for (const side of ["vm-native-dom", "vm-happy-dom", "vm-jsdom"]) {
      expect(failsJob(side)).toBe(false);
    }
  });

  it("saves the first round's profiles for the project-pool sides only", () => {
    expect(saveProfilesArgs("/p", "main", 1)).toEqual(["--save-profiles=/p/main"]);
    expect(saveProfilesArgs("/p", "jsdom", 1)).toEqual(["--save-profiles=/p/jsdom"]);
    expect(saveProfilesArgs("/p", "main", 2)).toEqual([]);
    expect(saveProfilesArgs("/p", "aa", 1)).toEqual([]);
    expect(saveProfilesArgs("/p", "realm", 1)).toEqual([]);
    expect(saveProfilesArgs(undefined, "main", 1)).toEqual([]);
    expect(
      parse(["--suite=x", "--main=/a", "--aa=/b", "--out=/o", "--save-profiles=/p"]).saveProfiles
    ).toBe("/p");
  });

  it("plans every suite that runs on more than one DOM, unless it is left out on purpose", () => {
    const plan = readPlan();
    for (const suite of suites) {
      const doms = ["native-dom", "happy-dom", "jsdom"].filter(
        (dom) => suite.commands[dom as never]
      );
      const left = Boolean(plan.notBenchmarked?.[suite.name]);
      expect(Boolean(suitePlan(plan, suite.name)), suite.name).toBe(doms.length > 1 && !left);
    }
    const browser = browserProjects(
      readFileSync(new URL("browser-mode.ts", import.meta.url), "utf8")
    );
    for (const name of Object.keys(plan.notBenchmarked ?? {}))
      expect(
        suites.some((suite) => suite.name === name) ||
          browser.some((project) => project.name === name),
        name
      ).toBe(true);
    expect(suitePlan(plan, "n8n")).toMatchObject({
      rounds: 3,
      warmup: false,
      ownCostRuns: 0,
      shards: 12
    });
  });
});

describe("suite schedule", () => {
  const schedule = (suite: string, ...extra: string[]) =>
    suiteSides(parse([`--suite=${suite}`, "--main=/main", "--aa=/aa", "--out=/out", ...extra]));

  it("rotates individual environments with common filters and separate caches", () => {
    const { sides, rounds, warmup } = schedule("tanstack-react-query", "--vm-forks");
    expect(rounds).toBe(5);
    expect(warmup).toBe(true);
    expect(sides.map((item) => item.side)).toEqual([
      "main",
      "happy-dom",
      "jsdom",
      "aa",
      "realm",
      "realm-aa",
      "noisolate-native-dom",
      "noisolate-happy-dom",
      "noisolate-jsdom",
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
      expect(args.includes("--env=ND_COMPARE_POOL=realm")).toBe(side.startsWith("realm"));
      expect(args.includes("--runner-arg=--no-isolate")).toBe(side.startsWith("noisolate-"));
      const cache = args.find((arg) => arg.startsWith("--runner-arg=--fsModuleCachePath="));
      expect(cache).toBeDefined();
      caches.add(cache!);
    }
    expect(caches.size).toBe(sides.length);
    expect(existsSync(jsdomVmVitestEnvironment)).toBe(true);
    expect(schedule("tanstack-react-query").sides).toHaveLength(9);
    // The isolation-off baseline is opt-in: a suite without it runs six sides.
    expect(schedule("reka-ui-core").sides).toHaveLength(6);
    expect(schedule("n8n").sides.map((item) => item.side)).not.toContain("noisolate-jsdom");
  });

  it("runs one part of a split suite on every side, without profiles", () => {
    const part = schedule("element-web", "--shard=2/2");
    expect(part.shard).toEqual({ index: 2, count: 2 });
    expect(part.sides.length).toBe(schedule("element-web").sides.length);
    for (const side of part.sides) {
      expect(side.args).toContain("--shard=2/2");
      expect(side.ownCostRuns).toBe(0);
    }
    expect(() =>
      parse(["--project=vueuse", "--main=/main", "--aa=/aa", "--out=/out", "--shard=1/2"])
    ).toThrow(/suites only/);
    expect(() => schedule("vueuse", "--shard=3/2")).toThrow(/--shard/);
  });

  it.each(["reka-ui-core", "directus", "element-web", "mattermost"])(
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
    expect(schedule("n8n")).toMatchObject({ rounds: 3, warmup: false });
    expect(schedule("vueuse").warmup).toBe(true);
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
        ? ["main", "aa", "realm", "realm-aa", "chromium"]
        : runner === "jest"
          ? ["main", "aa", "happy-dom"]
          : [
              "main",
              "aa",
              "realm",
              "realm-aa",
              "happy-dom",
              "noisolate-native-dom",
              "noisolate-happy-dom",
              "vm-native-dom",
              "vm-happy-dom"
            ]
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
      save("plan", {
        runner,
        rounds,
        warmup: true,
        separateProfiles: true,
        sides,
        machine: { cpu: "AMD EPYC 7763 64-Core Processor", cores: 4, memoryGB: 16 }
      });
    const write = (side: string, round: number, overrides = {}, profile = {}) => {
      const { dom } = sides.find((item) => item.side === side)!;
      const pool = side.startsWith("realm")
        ? "native-dom-vm-forks"
        : side.startsWith("vm-")
          ? "vmForks"
          : browser
            ? "threads"
            : "forks";
      const scale =
        dom !== "native-dom"
          ? 2
          : side === "aa"
            ? 1.1
            : side === "realm"
              ? 0.5
              : side === "realm-aa"
                ? 0.55
                : 1;
      const wallMs = [99000, 1000, 3000][round] * scale;
      const run = {
        wallMs,
        exitCode: 0,
        tests: { passed: 10, total: 10, failed: 0, skipped: 0, todo: 0 },
        unhandledErrors: false,
        workload:
          runner === "jest"
            ? undefined
            : {
                digest: "abc",
                count: 10,
                pools: [pool],
                domIsolate: [!side.startsWith("realm") && !side.startsWith("noisolate-")]
              },
        domVersion: dom === "happy-dom" ? "20.9.0" : dom === "chromium" ? "143.0" : "0.1.0",
        peakPssMB: wallMs / 10,
        ...overrides
      };
      const source = {
        checkouts: { [name]: { commit: "project" } },
        exclusions: {
          [name]: browser
            ? { excludedFiles: 2 }
            : {
                excludedFiles: 1,
                nativeDom: 3,
                byDom: { "happy-dom": 2 },
                skipList: 1,
                runInPlace: 1
              }
        },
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
        .filter(
          (line) => line.includes(`(${label}) |`) || line.includes(`(${label}, end-to-end) |`)
        )
        .join("\n");
    return { dir, plan, write, row, path, omit };
  }

  it("summarizes a suite merged from its parts like one measured whole", () => {
    const parts = [1, 2].map((index) => {
      const { dir } = fixture();
      for (const file of readdirSync(dir)) {
        // Split suites leave own cost out.
        if (file.endsWith("-profile.json")) {
          rmSync(join(dir, file));
          continue;
        }
        const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
        data.shard = { index, count: 2 };
        if (file.endsWith("-plan.json")) for (const side of data.sides) side.ownCostRuns = 0;
        writeFileSync(join(dir, file), JSON.stringify(data));
      }
      return dir;
    });
    const out = join(mkdtempSync(join(tmpdir(), "merged-")), "results");
    mergeParts(out, parts);
    const [suite] = summarize(out);
    expect(suite.plan?.shards).toBe(2);
    // Each side's rounds summed over the parts: twice one part's.
    expect(suite.sides.main["native-dom"]).toMatchObject({ wallMs: 4000, rounds: 2, issues: [] });
    expect(suite.sides.main["happy-dom"]).toMatchObject({ wallMs: 8000, issues: [] });
    expect(markdown([suite])).toContain("4.00 s | 8.00 s | 2.00x | OK");
  });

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
    // realmPool rows use realmPool's own A/A control.
    expect(row("realmPool")).toContain("10.0%, 10.0%");
    expect(summarize(dir)[0].sides["realm-aa"]["native-dom"]).toMatchObject({ wallMs: 1100 });
  });

  it("shows each finished project independently and keeps its results in the final summary", () => {
    const suite = summarize(fixture().dir);
    const browser = summarize(fixture(true).dir);
    const report = markdown(suite, "build");
    const combined = markdown([...suite, ...browser], "build");
    expect(report).toContain("## tanstack-react-query · suite");
    expect(combined).toContain("## Benchmarks");
    expect(combined).toContain("preact (realmPool, end-to-end) | chromium");
    const [overview, details] = report.split("<details>");
    // The project pool, the DOM comparison, leads; the isolation-off diagnostic follows.
    expect(overview).toContain("### Project pool (every DOM on the project's pool)");
    expect(overview).toContain("2.00 s | 4.00 s | 2.00x | OK");
    expect(report).toContain("### realmPool vs isolation off (diagnostic)");
    expect(report).toContain("1.00 s | 4.00 s | 4.00x | OK");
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
      "rounds",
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

  it("compares the tests of timed rounds only, not the warmup's", () => {
    const shortRun = {
      exitCode: 1,
      unhandledErrors: true,
      unhandledErrorOrigins: ["Error in an unknown file"],
      failedTests: [],
      tests: { passed: 8, total: 8, failed: 0, skipped: 0, todo: 0 },
      workload: { digest: "fewer", count: 8, pools: ["forks"], domIsolate: [true] }
    };
    const reasonsWith = (round: number) => {
      const { dir, write } = fixture();
      write("happy-dom", round, shortRun);
      const [entry] = summarize(dir);
      return [...comparisons([entry!], "main", "build")].find(({ ref }) => ref === "happy-dom")!
        .reasons;
    };
    expect(reasonsWith(0)).toEqual([]);
    expect(reasonsWith(1)).toContain("tests changed");
  });

  it("names the test files behind tests changed and different tests", () => {
    const { dir, write } = fixture();
    const workload = (files: Record<string, string>, digest = "abc") => ({
      workload: { digest, count: 10, pools: ["forks"], domIsolate: [true], files }
    });
    for (const side of ["main", "happy-dom"])
      for (const round of [0, 1, 2])
        write(side, round, workload({ "a.test.ts": "1", "b.test.ts": "2" }));
    expect(markdown(summarize(dir))).not.toContain("Which tests differ");
    write("main", 2, workload({ "a.test.ts": "1", "b.test.ts": "3" }, "abd"));
    const text = markdown(summarize(dir));
    expect(text).toContain("### Which tests differ");
    expect(text).toContain(
      "- tanstack-react-query (forks), native-dom: tests changed between rounds in `b.test.ts`"
    );
    for (const round of [0, 1, 2])
      write(
        "main",
        round,
        workload({ "a.test.ts": "1", "b.test.ts": "2", "c.test.ts": "4" }, "abe")
      );
    expect(markdown(summarize(dir))).toContain(
      "- tanstack-react-query (forks): native-dom and happy-dom ran different tests in `c.test.ts`"
    );
  });

  it("accepts known failures that run in place, but no other failure", () => {
    const { write, row, dir } = fixture();
    const accepted = {
      exitCode: 0,
      tests: { passed: 8, total: 10, failed: 2, skipped: 0, todo: 0 },
      acceptedFailures: ["a > one", "a > two"],
      failedTests: []
    };
    for (const round of [0, 1, 2]) write("main", round, accepted);
    expect(row("forks")).toContain("2.00x");
    expect(row("forks")).not.toContain("different tests");
    // A few other failures leave the run counting, recorded by name.
    write("main", 1, { ...accepted, exitCode: 1, failedTests: ["b > three"] });
    expect(row("forks")).toContain("2.00x");
    expect(markdown(summarize(dir))).toContain(
      "| native-dom, project pool | `b > three` | 1 of 3 |"
    );
    // More than the allowance (3 here) don't.
    write("main", 1, {
      ...accepted,
      exitCode: 1,
      tests: { ...accepted.tests, passed: 4, failed: 6 },
      failedTests: ["b > three", "b > four", "b > five", "b > six"]
    });
    expect(row("forks")).toContain("failed tests/run");
  });

  it("accepts a browser run that failed only in known failures run in place", () => {
    const { write, row } = fixture(true);
    const accepted = {
      exitCode: 0,
      tests: { passed: 9, total: 10, failed: 1, skipped: 0, todo: 0 },
      acceptedFailures: ["carousel.spec.ts > VInfiniteCarousel > reversed"],
      failedTests: []
    };
    for (const round of [0, 1, 2]) write("main", round, accepted);
    expect(row("threads")).toContain("2.00x");
    write("main", 1, { ...accepted, exitCode: 1, failedTests: ["other.spec.ts > other"] });
    expect(row("threads")).toContain("2.00x");
    write("main", 1, accepted);
    // A failing exit with nothing to show why still fails.
    write("main", 2, { ...accepted, exitCode: 1, tests: { ...accepted.tests, failed: 1 } });
    expect(row("threads")).toContain("failed tests/run");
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

  it("publishes the failures of runs that still counted, by project", () => {
    const { dir, write } = fixture();
    write("main", 1, {
      exitCode: 1,
      tests: { passed: 9, total: 10, failed: 1, skipped: 0, todo: 0 },
      failedTests: ["a.spec.ts > flaky\u001b[31m"]
    });
    write("happy-dom", 2, { exitCode: 1, unhandledErrors: true, failedTests: [] });
    const matrix = [
      { id: "suite-tanstack-react-query", name: "tanstack-react-query", kind: "suite" as const }
    ];
    const meta = {
      id: 1,
      number: 1,
      attempt: 1,
      full: false,
      nativeCommit: "build",
      publishedAt: "2026-12-15T00:00:00Z"
    };
    const run = dashboardRun(summarize(dir), matrix, meta);
    expect(run.projects[0]?.failures).toEqual([
      { side: "native-dom, project pool", test: "a.spec.ts > flaky [31m", runs: 1, of: 3 },
      { side: "happy-dom", test: "Unhandled error", runs: 1, of: 3 }
    ]);
    expect(
      run.rows.find(({ group, reference }) => group === "main" && reference === "happy-dom")
    ).toMatchObject({ reasons: [] });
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

  it("keeps the ratio key across machines, but not across Node releases", () => {
    const { dir, path } = fixture();
    const planFile = path("plan");
    const plan = JSON.parse(readFileSync(planFile, "utf8"));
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
    const history = (cpu: string, nodeVersion: string) => {
      const machine = { cpu, cores: 4, memoryGB: 16 };
      const environment = `${cpu} ${nodeVersion}`;
      writeFileSync(planFile, JSON.stringify({ ...plan, environment, nodeVersion, machine }));
      return dashboardRun(summarize(dir), matrix, meta).rows.find(({ group }) => group === "main")!
        .history!;
    };
    const epyc = history("EPYC", "v26.15.0");
    const xeon = history("Xeon", "v26.15.0");
    expect(epyc.ratioKey).toMatch(/^[0-9a-f]{16}$/);
    expect(xeon.ratioKey).toBe(epyc.ratioKey);
    expect(xeon.key).not.toBe(epyc.key);
    expect(history("EPYC", "v26.16.0").ratioKey).not.toBe(epyc.ratioKey);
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
    const endToEnd = row("realmPool")
      .split("\n")
      .filter((line) => line.includes("end-to-end"))
      .join("\n");
    expect(endToEnd).toContain("tests changed");
    expect(endToEnd).not.toContain("4.00x");
  });

  it("compares realmPool with references that turn isolation off, apart from end-to-end rows", () => {
    const { dir, write, row } = fixture();
    const [entry] = summarize(dir);
    expect(entry.sides.noisolate["happy-dom"]).toMatchObject({ wallMs: 4000, issues: [] });
    const matched = row("realmPool")
      .split("\n")
      .find((line) => !line.includes("end-to-end"));
    expect(matched).toContain("1.00 s | 4.00 s | 4.00x | OK");
    expect(row("realmPool")).toMatch(/end-to-end\) \| happy-dom \| 1\.00 s \| 4\.00 s \| 4\.00x/);
    write("realm", 2, {
      workload: { digest: "abc", count: 10, pools: ["native-dom-vm-forks"], domIsolate: [true] }
    });
    const lines = row("realmPool").split("\n");
    expect(lines.find((line) => !line.includes("end-to-end"))).toContain("isolation mismatch");
    expect(lines.find((line) => line.includes("end-to-end"))).toContain("4.00x | OK");
    write("realm", 2);
    write("noisolate-happy-dom", 2, {
      workload: { digest: "abc", count: 10, pools: ["forks"], domIsolate: [true] }
    });
    expect(row("realmPool")).toContain("isolation mismatch");
  });

  it("compares native-dom with isolation off like for like, as an indicative diagnostic", () => {
    const { dir, write } = fixture();
    const meta = {
      id: 1,
      number: 1,
      attempt: 1,
      publishedAt: "2026-12-16T00:00:00Z",
      full: false,
      nativeCommit: "build"
    };
    const matrix = [
      { id: "suite-tanstack-react-query", name: "tanstack-react-query", kind: "suite" as const }
    ];
    const off = () =>
      dashboardRun(summarize(dir), matrix, meta).rows.find((row) => row.group === "noisolate")!;
    expect(off()).toMatchObject({
      reference: "happy-dom",
      pool: "forks",
      baseline: "isolation off",
      endToEnd: false,
      indicative: true,
      reasons: [],
      machine: { cpu: "AMD EPYC 7763 64-Core Processor", cores: 4, memoryGB: 16 }
    });
    expect(off().other!.wallMs! / off().native!.wallMs!).toBe(2);
    expect(markdown(summarize(dir))).toContain("Isolation off (every DOM");
    expect(markdown(summarize(dir))).toContain("(forks, isolation off) | happy-dom");
    write("noisolate-native-dom", 2, {
      workload: { digest: "abc", count: 10, pools: ["forks"], domIsolate: [true] }
    });
    expect(off().reasons).toContain("isolation mismatch");
  });

  it("publishes what every side left out, reference versions, A/A noise and ties", () => {
    const { dir, write } = fixture();
    const meta = {
      id: 1,
      number: 1,
      attempt: 1,
      publishedAt: "2026-12-15T00:00:00Z",
      full: false,
      nativeCommit: "build"
    };
    const matrix = [
      { id: "suite-tanstack-react-query", name: "tanstack-react-query", kind: "suite" as const }
    ];
    const rows = (dir: string) => dashboardRun(summarize(dir), matrix, meta).rows;
    const all = rows(dir);
    const [main, matched, realm] = ["main", "realm-matched", "realm"].map((group) =>
      all.find((row) => row.group === group)!
    );
    expect(all[0].group).toBe("main");
    expect(main).toMatchObject({
      group: "main",
      baseline: "project pool",
      endToEnd: false,
      indicative: false,
      tie: { wallMs: false, peakPssMB: false },
      excluded: { excludedFiles: 1, nativeDom: 3, byDom: { "happy-dom": 2 }, skipList: 1 },
      other: { domVersion: "20.9.0", rounds: 2 }
    });
    expect(main.noise.wallMs).toBeCloseTo(Math.log(1.1));
    expect(main.native).not.toHaveProperty("domVersion");
    expect(matched).toMatchObject({ group: "realm-matched", baseline: "isolation off" });
    expect(realm).toMatchObject({ group: "realm", endToEnd: true });
    expect(markdown(summarize(dir))).toContain(
      "| tanstack-react-query · suite | 3 | 2 (happy-dom) | 1 | 1 | 1 |"
    );
    // A reference inside the A/A spread is a tie, not a win.
    for (const round of [1, 2])
      write("happy-dom", round, {
        wallMs: [0, 1050, 3150][round],
        peakPssMB: [0, 105, 315][round]
      });
    const mainRow = () => rows(dir).find((row) => row.group === "main")!;
    expect(mainRow().tie).toEqual({ wallMs: true, peakPssMB: true });
    expect(markdown(summarize(dir))).toContain("1.05x | within A/A noise");
    write("happy-dom", 2, { domVersion: "20.10.0" });
    expect(mainRow().reasons).toContain("DOM version changed");
  });

  it("marks a single round as indicative", () => {
    const { dir, plan, path } = fixture();
    plan(1);
    rmSync(path("main-2"));
    for (const side of [
      "aa",
      "realm",
      "realm-aa",
      "happy-dom",
      "noisolate-happy-dom",
      "vm-native-dom",
      "vm-happy-dom"
    ])
      rmSync(path(`${side}-2`));
    const report = markdown(summarize(dir));
    expect(report).toContain("2.00x | indicative");
  });

  it("takes the middle of an even count as the mean of the two", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });
});

describe("time limits", () => {
  const minute = 60_000;
  it("reads the deadline the workflow sets, and none outside CI", () => {
    expect(deadlineOf({ BENCHMARK_DEADLINE: "1700000000" })).toBe(1_700_000_000_000);
    expect(deadlineOf({})).toBeUndefined();
    expect(deadlineOf({ BENCHMARK_DEADLINE: "soon" })).toBeUndefined();
  });

  it("limits a run to three times its side's first run, at least 10 minutes, within the deadline", () => {
    expect(runLimit(0, undefined)).toBeUndefined();
    expect(runLimit(0, undefined, 2 * minute)).toBe(10 * minute);
    expect(runLimit(0, undefined, 17 * minute)).toBe(51 * minute);
    expect(runLimit(0, 300 * minute)).toBe(300 * minute);
    expect(runLimit(280 * minute, 300 * minute, 17 * minute)).toBe(20 * minute);
    // Past the deadline a run still gets a minute, so it reports instead of failing to start.
    expect(runLimit(400 * minute, 300 * minute)).toBe(minute);
  });

  it("projects the rounds left and the profiles, so a slow runner stops after its first round", () => {
    // Run #21's n8n part 10: a 99-minute warmup round, 5 rounds left, about 250 minutes to go.
    const end = projectedEnd(0, 99 * minute, 5, 5, [{ ms: 17 * minute, ownCostRuns: 0 }]);
    expect(end).toBe(495 * minute);
    expect(end > 250 * minute).toBe(true);
    // A healthy part: 15-minute rounds and one profiled side.
    expect(projectedEnd(0, 15 * minute, 5, 5, [{ ms: 2 * minute, ownCostRuns: 1 }])).toBe(
      (75 + 15) * minute
    );
  });
});
