import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  categories,
  categoryOf,
  cpuBreakdown,
  projectCpuBreakdowns,
  sanitizeCpuBreakdowns
} from "./benchmark-cpu-breakdown.js";
import { cpuBreakdownPath as feedPath } from "./benchmark-dashboard.js";

const { cpuBreakdownPath } = await import(
  new URL("../dashboard/cpu-breakdown.js", import.meta.url).href
);

const modules = "file:///home/runner/realworld/deps/app/node_modules";
const frame = (functionName: string, url = "") => ({ functionName, url });
const at = (category: (typeof categories)[number]) => categories.indexOf(category);

describe("categories", () => {
  it("names whose code ran", () => {
    expect(categoryOf(frame("f", `${modules}/@native-dom/vitest/index.js`))).toBe("native-dom");
    expect(
      categoryOf(frame("f", `${modules}/.pnpm/happy-dom@20/node_modules/happy-dom/a.js`))
    ).toBe("happy-dom");
    expect(categoryOf(frame("f", `${modules}/jsdom/lib/a.js`))).toBe("jsdom");
    expect(categoryOf(frame("f", `${modules}/@vitest/runner/dist/a.js`))).toBe("test runner");
    expect(categoryOf(frame("f", `${modules}/react-dom/cjs/a.js`))).toBe("dependencies");
    expect(categoryOf(frame("f", "node:internal/x"))).toBe("node");
    expect(categoryOf(frame("(garbage collector)"))).toBe("v8 / gc");
    // A checkout path that happens to contain "native-dom" is still the project's code.
    expect(
      categoryOf(frame("f", "file:///home/runner/work/monitor-native-dom/tmp/a.test.ts"))
    ).toBe("tests & app");
  });
});

describe("breakdown", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // root → test → appendChild (jsdom) → parse (parse5, called by jsdom)
  //             → dispatchEvent (jsdom) → listener (test) → render (react-dom)
  // plus idle.
  const profile = {
    nodes: [
      { id: 1, callFrame: frame("(root)"), children: [2, 5] },
      {
        id: 2,
        callFrame: frame("test", "file:///home/runner/realworld/app/a.test.ts"),
        children: [3, 6]
      },
      { id: 3, callFrame: frame("appendChild", `${modules}/jsdom/lib/node.js`), children: [4] },
      { id: 4, callFrame: frame("parse", `${modules}/parse5/dist/index.js`) },
      { id: 5, callFrame: frame("(idle)") },
      { id: 6, callFrame: frame("dispatchEvent", `${modules}/jsdom/lib/e.js`), children: [7] },
      {
        id: 7,
        callFrame: frame("listener", "file:///home/runner/realworld/app/a.test.ts"),
        children: [8]
      },
      { id: 8, callFrame: frame("render", `${modules}/react-dom/cjs/a.js`) }
    ],
    // Each sample lasts until the next: 3 → 1 ms, 4 → 2 ms, 5 (idle) → 4 ms, 8 → 3 ms, 2 → 0.
    samples: [3, 4, 5, 8, 2],
    timeDeltas: [0, 1000, 2000, 4000, 3000]
  };

  function write(directory: string, pid: number, worker = true) {
    writeFileSync(
      join(directory, `CPU.20261215.000000.${pid}.0.001.cpuprofile`),
      JSON.stringify(profile)
    );
    if (worker) writeFileSync(join(directory, `${pid}.vitest-worker`), "");
  }

  it("sums worker profiles by category, skipping idle time and non-workers", () => {
    dir = mkdtempSync(join(tmpdir(), "cpu-"));
    write(dir, 101);
    write(dir, 102);
    write(dir, 103, false);
    const result = cpuBreakdown(dir)!;
    expect(result.workers).toBe(2);
    expect(result.totalMs).toBe(12);
    const expected = new Array(categories.length).fill(0);
    // appendChild 1 ms and parse5 2 ms (called by jsdom) per worker.
    expected[at("jsdom")] = 6;
    // React run from a test listener stays a dependency, though jsdom dispatched the event.
    expected[at("dependencies")] = 6;
    expect(result.totals).toEqual(expected);
  });

  it("charges native code and builtins to the file that called them", () => {
    dir = mkdtempSync(join(tmpdir(), "cpu-"));
    const native = {
      nodes: [
        { id: 1, callFrame: frame("(root)"), children: [2, 6] },
        {
          id: 2,
          callFrame: frame("test", "file:///home/runner/realworld/app/a.test.ts"),
          children: [3]
        },
        {
          id: 3,
          callFrame: frame("appendChild", `${modules}/@native-dom/runtime/a.js`),
          children: [4]
        },
        // A Rust binding (no URL) and a Node module it calls.
        { id: 4, callFrame: frame("appendChild"), children: [5] },
        { id: 5, callFrame: frame("emit", "node:events") },
        {
          id: 6,
          callFrame: frame("processTicksAndRejections", "node:internal/process/task_queues"),
          children: [7]
        },
        { id: 7, callFrame: frame("(garbage collector)") }
      ],
      samples: [4, 5, 6, 7, 2],
      timeDeltas: [0, 1000, 2000, 4000, 8000]
    };
    writeFileSync(join(dir, "CPU.1.2.9.0.001.cpuprofile"), JSON.stringify(native));
    const totals = cpuBreakdown(dir)!.totals;
    expect(totals[at("native-dom")]).toBe(3);
    expect(totals[at("node")]).toBe(4);
    expect(totals[at("v8 / gc")]).toBe(8);
  });

  it("finds each DOM's directory", () => {
    dir = mkdtempSync(join(tmpdir(), "cpu-"));
    const side = join(dir, "main", "query-jsdom");
    mkdirSync(side, { recursive: true });
    write(side, 101);
    mkdirSync(join(dir, "main", "query-unknown"));
    expect(Object.keys(projectCpuBreakdowns(dir))).toEqual(["jsdom"]);
  });
});

describe("publishing", () => {
  const entry = {
    workers: 2,
    totalMs: 5,
    categories,
    totals: [0, 0, 3, 0, 1, 0, 0, 1]
  };

  it("rebuilds a valid file and drops anything else", () => {
    expect(sanitizeCpuBreakdowns({ version: 2, doms: { jsdom: entry, evil: entry } })).toEqual({
      version: 2,
      doms: { jsdom: entry }
    });
    expect(sanitizeCpuBreakdowns({ version: 1, doms: { jsdom: entry } })).toBeUndefined();
    for (const bad of [
      { ...entry, totals: [1, 2] },
      { ...entry, totals: [0, 0, -1, 0, 0, 0, 0, 0] },
      { ...entry, totals: [0, 0, "3", 0, 0, 0, 0, 0] },
      { ...entry, workers: 0 },
      { ...entry, categories: ["x"] }
    ])
      expect(sanitizeCpuBreakdowns({ version: 2, doms: { jsdom: bad } })).toBeUndefined();
    const extra = sanitizeCpuBreakdowns({ version: 2, doms: { jsdom: { ...entry, name: "x" } } });
    expect(extra?.doms.jsdom).not.toHaveProperty("name");
  });

  it("stores files under the run, and the dashboard only follows its own run's", () => {
    expect(feedPath("suite-query", 42)).toBe("cpu-breakdown/42/suite-query.json");
    expect(feedPath("../x", 42)).toBeUndefined();
    const run = {
      id: 42,
      projects: [
        { name: "query", kind: "suite", cpuBreakdown: "cpu-breakdown/42/suite-query.json" },
        { name: "other", kind: "suite", cpuBreakdown: "cpu-breakdown/41/suite-other.json" },
        { name: "evil", kind: "suite", cpuBreakdown: "https://example.com/x.json" }
      ]
    };
    expect(cpuBreakdownPath(run, "query", "suite")).toBe("cpu-breakdown/42/suite-query.json");
    expect(cpuBreakdownPath(run, "query", "browser")).toBeUndefined();
    expect(cpuBreakdownPath(run, "other", "suite")).toBeUndefined();
    expect(cpuBreakdownPath(run, "evil", "suite")).toBeUndefined();
  });
});
