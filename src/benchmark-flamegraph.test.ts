import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  categories,
  categoryOf,
  type FlameNode,
  flamegraph,
  projectFlamegraphs,
  sanitizeFlamegraphs,
  shortPath
} from "./benchmark-flamegraph.js";
import { flamegraphPath as feedFlamegraphPath } from "./benchmark-dashboard.js";

const { flamegraphPath, prepare, layout, collapse, categoryTotals } = await import(
  new URL("../dashboard/flamegraph.js", import.meta.url).href
);

const modules = "file:///home/runner/realworld/deps/app/node_modules";
const frame = (functionName: string, url = "") => ({ functionName, url });

describe("profile paths and categories", () => {
  it("keeps package-relative or project-relative paths only", () => {
    expect(shortPath(`${modules}/.pnpm/jsdom@27/node_modules/jsdom/lib/api.js`)).toBe(
      "jsdom/lib/api.js"
    );
    expect(shortPath("file:///home/runner/realworld/query/src/a%20b.test.tsx")).toBe(
      "src/a b.test.tsx"
    );
    expect(shortPath("node:internal/modules/esm/loader")).toBe("node:internal/modules/esm/loader");
    expect(shortPath("file:///somewhere/else/deep/x/y.js")).toBe("deep/x/y.js");
  });

  it("names whose code ran", () => {
    expect(categoryOf(frame("f", `${modules}/@native-dom/vitest/index.js`))).toBe("native-dom");
    expect(categoryOf(frame("f", `${modules}/happy-dom/lib/a.js`))).toBe("happy-dom");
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

describe("merged flamegraph", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // root → test (app) → appendChild (jsdom) → parse (parse5, called by jsdom), plus idle.
  const profile = {
    nodes: [
      { id: 1, callFrame: frame("(root)"), children: [2, 5] },
      {
        id: 2,
        callFrame: frame("test", "file:///home/runner/realworld/app/a.test.ts"),
        children: [3]
      },
      {
        id: 3,
        callFrame: frame("appendChild", `${modules}/jsdom/lib/node.js`),
        children: [4]
      },
      { id: 4, callFrame: frame("parse", `${modules}/parse5/dist/index.js`) },
      { id: 5, callFrame: frame("(idle)") }
    ],
    samples: [3, 4, 4, 5, 2],
    timeDeltas: [0, 1000, 2000, 3000, 4000]
  };

  function write(name: string, pid: number, worker = true) {
    writeFileSync(
      join(dir, `CPU.20261215.000000.${pid}.0.001.cpuprofile`),
      JSON.stringify(profile)
    );
    if (worker) writeFileSync(join(dir, `${pid}.vitest-worker`), "");
  }

  it("merges worker profiles by call path, skipping idle time and non-workers", () => {
    dir = mkdtempSync(join(tmpdir(), "flame-"));
    write("a", 101);
    write("b", 102);
    write("c", 103, false);
    const graph = flamegraph(dir, 0)!;
    expect(graph.workers).toBe(2);
    // Per profile: appendChild 1 ms, parse 2+3 ms; idle 4 ms skipped; the last sample has no gap.
    expect(graph.totalMs).toBe(12);
    const [test] = graph.root[3];
    expect(test[0]).toBe("test\ta.test.ts");
    const [append] = test[3];
    expect(append).toEqual([
      "appendChild\tjsdom/lib/node.js",
      categories.indexOf("jsdom"),
      2,
      [["parse\tparse5/dist/index.js", categories.indexOf("jsdom"), 10, []]]
    ]);
  });

  it("folds frames under the share into one node and finds DOM directories", () => {
    dir = mkdtempSync(join(tmpdir(), "flame-"));
    const side = join(dir, "main", "query-jsdom");
    mkdirSync(side, { recursive: true });
    const previous = dir;
    dir = side;
    write("a", 101);
    dir = previous;
    const doms = projectFlamegraphs(dir);
    expect(Object.keys(doms)).toEqual(["jsdom"]);
    // One worker: 6 ms. parse (5 ms) is under 90% of it, too small to fold on its own: it
    // becomes its caller's self time.
    const folded = flamegraph(side, 0.9)!;
    expect(folded.root[3].map((node: FlameNode) => node[0])).toEqual(["test\ta.test.ts"]);
    expect(JSON.stringify(folded.root)).not.toContain("parse5");
    expect(folded.root[3][0][3][0][2]).toBe(6);
  });
});

it("folds more of a profile with too many frames to keep", () => {
  const dir = mkdtempSync(join(tmpdir(), "flame-"));
  try {
    // 20,000 leaf frames under one caller, each 1 ms: 0.002 keeps them all, too many.
    const leaves = Array.from({ length: 20_000 }, (_, index) => ({
      id: index + 3,
      callFrame: frame(`f${index}`, "file:///home/runner/realworld/app/a.ts")
    }));
    const profile = {
      nodes: [
        { id: 1, callFrame: frame("(root)"), children: [2] },
        { id: 2, callFrame: frame("caller"), children: leaves.map(({ id }) => id) },
        ...leaves
      ],
      samples: [...leaves.map(({ id }) => id), 1],
      timeDeltas: [0, ...leaves.map(() => 1000)]
    };
    writeFileSync(join(dir, "CPU.1.2.7.0.001.cpuprofile"), JSON.stringify(profile));
    const graph = flamegraph(dir, 0.00001)!;
    expect(graph.share).toBeGreaterThan(0.00001);
    expect(JSON.stringify(graph.root).split("\\t").length).toBeLessThan(15_001);
    expect(graph.totalMs).toBe(20_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("publishing", () => {
  const graph = {
    version: 1,
    workers: 2,
    totalMs: 5,
    share: 0.002,
    categories,
    root: ["all workers", 7, 1, [["f", 2, 4, []]]]
  };

  it("rebuilds a valid file and drops anything else", () => {
    expect(sanitizeFlamegraphs({ version: 1, doms: { jsdom: graph, evil: graph } })).toEqual({
      version: 1,
      doms: { jsdom: graph }
    });
    expect(sanitizeFlamegraphs({ version: 2, doms: { jsdom: graph } })).toBeUndefined();
    expect(sanitizeFlamegraphs({ version: 1, doms: { jsdom: { ...graph, share: 2 } } })).toBe(
      undefined
    );
    const bad = { ...graph, root: ["all", 99, 1, []] };
    expect(sanitizeFlamegraphs({ version: 1, doms: { jsdom: bad } })).toBeUndefined();
    const long = { ...graph, root: ["x".repeat(1000), 7, 1, []] };
    expect(
      sanitizeFlamegraphs({ version: 1, doms: { jsdom: long } })!.doms.jsdom.root[0]
    ).toHaveLength(300);
  });

  it("stores files under the run, and the dashboard only follows its own run's", () => {
    expect(feedFlamegraphPath("suite-query", 42)).toBe("flamegraphs/42/suite-query.json");
    expect(feedFlamegraphPath("../x", 42)).toBeUndefined();
    const run = {
      id: 42,
      projects: [
        {
          name: "query",
          kind: "suite",
          flamegraph: "flamegraphs/42/suite-query.json"
        },
        {
          name: "other",
          kind: "suite",
          flamegraph: "flamegraphs/41/suite-other.json"
        },
        {
          name: "evil",
          kind: "suite",
          flamegraph: "https://example.com/x.json"
        }
      ]
    };
    expect(flamegraphPath(run, "query", "suite")).toBe("flamegraphs/42/suite-query.json");
    expect(flamegraphPath(run, "query", "browser")).toBeUndefined();
    expect(flamegraphPath(run, "other", "suite")).toBeUndefined();
    expect(flamegraphPath(run, "evil", "suite")).toBeUndefined();
  });
});

describe("dashboard flame chart", () => {
  // all → runner a → runner b → (jsdom x 6, app y 2); all → gc 2
  const tree = [
    "all",
    7,
    0,
    [
      [
        "a",
        3,
        0,
        [
          [
            "b",
            3,
            0,
            [
              ["x", 2, 6, []],
              ["y", 4, 2, []]
            ]
          ]
        ]
      ],
      ["(garbage collector)", 7, 2, []]
    ]
  ];

  it("totals categories and lays out a zoomed subtree with its ancestors", () => {
    const root = prepare(tree);
    expect(root.total).toBe(10);
    expect(categoryTotals(root, 8)).toEqual([0, 0, 6, 0, 2, 0, 0, 2]);
    const x = root.children[0].children[0].children[0];
    const cells = layout(root.children[0]);
    expect(cells[0]).toMatchObject({
      node: root,
      depth: 0,
      width: 1,
      context: true
    });
    expect(cells.find((cell: { node: unknown }) => cell.node === x)).toMatchObject({
      depth: 3,
      x: 0,
      width: 0.75
    });
  });

  it("folds single-child runner chains but never a DOM's frames", () => {
    const root = collapse(prepare(tree), new Set([0, 1, 2]));
    const [chain] = root.children;
    expect(chain.chain).toEqual(["a", "b"]);
    expect(chain.children.map((child: { name: string }) => child.name)).toEqual(["x", "y"]);
    expect(chain.children[0].parent).toBe(chain);
  });
});
