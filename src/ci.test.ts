import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { browserProjects, matrix } from "./ci-matrix.js";
import { extractReport, markdown, summarizeJob } from "./compatibility-summary.js";

describe("ci-matrix", () => {
  it("finds every browser-mode project with its checkout", () => {
    const source = readFileSync(new URL("browser-mode.ts", import.meta.url), "utf8");
    const projects = browserProjects(source);
    expect(projects).toContainEqual({ name: "preact", checkout: "preact" });
    expect(projects).toContainEqual({ name: "vueuse", checkout: "vueuse-browser" });
    // Every project entry of browser-mode.ts, so a format change can't drop one.
    expect(projects).toContainEqual({ name: "base-ui-solid", checkout: "base-ui-solid" });
    expect(projects).toHaveLength([...source.matchAll(/^ +checkout: "/gm)].length);
  });

  it("selects by name, and by kind with a prefix", () => {
    expect(matrix("vueuse").map((entry) => entry.id)).toEqual(["suite-vueuse", "browser-vueuse"]);
    expect(matrix("browser:vueuse").map((entry) => entry.id)).toEqual(["browser-vueuse"]);
    expect(matrix("tanstack-solid-query")[0]).toMatchObject({
      checkout: "tanstack-query",
      tier: "default"
    });
    expect(() => matrix("no-such-suite")).toThrow(/Unknown suite/);
    const all = matrix("all");
    expect(new Set(all.map((entry) => entry.id)).size).toBe(all.length);
  });

  it("leaves the projects the plan's notBenchmarked lists out of benchmark matrices only", () => {
    const ids = (benchmark: boolean) => matrix("all", benchmark).map((entry) => entry.id);
    expect(ids(false)).toContain("browser-trilium-ckeditor5");
    expect(ids(true)).not.toContain("browser-trilium-ckeditor5");
    expect(ids(true)).toContain("browser-preact");
  });
});

describe("compatibility-summary", () => {
  it("reads the report after bench:browser's progress lines", () => {
    expect(extractReport('preact [native-dom]\n  run 1\n{\n  "runs": []\n}\n')).toEqual({
      runs: []
    });
    expect(extractReport('{\n  "results": []\n}\n')).toEqual({ results: [] });
    expect(extractReport("skip x: missing\n")).toBeUndefined();
  });

  it("counts the native-dom run", () => {
    const tests = { passed: 9, failed: 1, skipped: 2, todo: 0, total: 12 };
    const row = summarizeJob(
      { id: "suite-a", kind: "suite", name: "a", exitCode: 1, wallSeconds: 30 },
      {
        results: [
          {
            dom: "native-dom",
            exitCode: 1,
            tests,
            failedTests: ["f > t"],
            realmLeakWarnings: 3,
            realmLeakCapped: true
          }
        ]
      }
    );
    expect(row).toMatchObject({ status: "fail", tests, failedTests: 1, realmLeaks: "3+" });
    const missing = summarizeJob(
      { id: "browser-b", kind: "browser", name: "b", exitCode: 0, wallSeconds: 1 },
      undefined
    );
    expect(missing.status).toBe("no result");
    expect(missing.realmLeaks).toBeUndefined();
    expect(markdown([row, missing], "abc")).toContain(
      "| a | suite | ❌ fail | 1 | 9 | 1 | 2 | 12 | 3+ | 30 |"
    );
  });
});
