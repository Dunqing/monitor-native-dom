import { describe, expect, it } from "vitest";
import { lastFullRun, reasonToRun } from "./benchmark-unchanged.js";

const run = {
  id: 1,
  number: 34,
  full: true,
  inProgress: false,
  nativeCommit: "abc",
  nodeVersions: ["v26.15.0"],
  projects: [{ name: "vueuse", reported: true, status: "success" }]
};
const now = { nativeCommit: "abc", nodeVersion: "v26.15.0", changedFiles: [] as string[] };

describe("skipping an unchanged scheduled run", () => {
  it("skips only when the last full run measured the same thing", () => {
    expect(reasonToRun(run, now)).toBeUndefined();
    expect(reasonToRun(run, { ...now, nativeCommit: "def" })).toMatch(/new commit/);
    expect(reasonToRun(run, { ...now, nodeVersion: "v26.16.0" })).toBe("Node is now v26.16.0");
    expect(reasonToRun(undefined, now)).toMatch(/no full run/);
  });

  it("repeats a run that did not finish or lost a project", () => {
    expect(reasonToRun({ ...run, inProgress: true }, now)).toMatch(/did not finish/);
    for (const project of [
      { name: "n8n", reported: false },
      { name: "n8n", reported: true, status: "failure" },
      { name: "n8n", reported: true, status: "cancelled" },
      { name: "n8n", reported: true }
    ])
      expect(reasonToRun({ ...run, projects: [...run.projects, project] }, now)).toMatch(/failed/);
  });

  it("ignores changes to the dashboard, docs and tests, and runs for any other file", () => {
    const changed = (...changedFiles: string[]) => reasonToRun(run, { ...now, changedFiles });
    expect(
      changed("dashboard/trends.js", "README.md", "docs/harness.md", "src/benchmark.test.ts")
    ).toBeUndefined();
    for (const file of [
      "benchmarks/benchmark-plan.json",
      "pnpm-lock.yaml",
      "src/realworld-suites.ts",
      ".github/workflows/benchmark-project.yml",
      "something-new.txt"
    ])
      expect(changed("README.md", file)).toBe(`${file} changed`);
    expect(reasonToRun(run, { ...now, changedFiles: undefined })).toMatch(/unknown/);
  });

  it("compares with the newest full run, not a targeted one", () => {
    const targeted = { ...run, number: 40, full: false };
    expect(lastFullRun([{ ...run, number: 33 }, targeted, run])?.number).toBe(34);
  });
});
