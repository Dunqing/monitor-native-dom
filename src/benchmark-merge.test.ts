import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeParts } from "./benchmark-merge.js";

const plan = (index: number, count = 2, rounds = 3) => ({
  runner: "vitest",
  rounds,
  warmup: true,
  sides: [
    { side: "main", dom: "native-dom", ownCostRuns: 0 },
    { side: "jsdom", dom: "jsdom", ownCostRuns: 0 }
  ],
  shard: { index, count }
});

const report = (index: number, dom: string, wallMs: number, passed: number) => ({
  shard: { index, count: 2 },
  results: [
    {
      suite: "n8n",
      dom,
      index: 1,
      shard: `${index}/2`,
      exitCode: 0,
      wallMs,
      peakPssMB: wallMs / 10,
      tests: { passed, failed: 0, skipped: 0, todo: 0, total: passed },
      workload: {
        digest: `${dom}-${index}`,
        count: passed,
        pools: ["forks"],
        files: { [`part${index}.test.ts`]: `${dom}${index}` }
      }
    }
  ]
});

function part(root: string, index: number, files: Record<string, unknown>) {
  const dir = join(root, `part-${index}`);
  mkdirSync(dir, { recursive: true });
  for (const [file, data] of Object.entries(files))
    writeFileSync(join(dir, file), JSON.stringify(data));
  return dir;
}

describe("mergeParts", () => {
  it("merges each side and round across the parts and marks the plan as split", () => {
    const root = mkdtempSync(join(tmpdir(), "merge-"));
    const parts = [1, 2].map((index) =>
      part(root, index, {
        "suite-n8n-plan.json": plan(index),
        "suite-n8n-main-1.json": report(index, "native-dom", 1000 * index, 10),
        "suite-n8n-jsdom-1.json": report(index, "jsdom", 1500 * index, 10),
        // Only part 1 got this far: left out rather than reported as the whole suite.
        ...(index === 1 ? { "suite-n8n-main-2.json": report(1, "native-dom", 900, 10) } : {})
      })
    );
    const out = join(root, "merged");
    const result = mergeParts(out, parts);
    expect(result).toMatchObject({ suite: "n8n", parts: 2, merged: 2 });
    expect(result.left).toEqual(["suite-n8n-main-2.json"]);
    expect(readdirSync(out).sort()).toEqual([
      "suite-n8n-jsdom-1.json",
      "suite-n8n-main-1.json",
      "suite-n8n-plan.json"
    ]);
    const merged = JSON.parse(readFileSync(join(out, "suite-n8n-plan.json"), "utf8"));
    expect(merged.shards).toBe(2);
    expect(merged.shard).toBeUndefined();
    const main = JSON.parse(readFileSync(join(out, "suite-n8n-main-1.json"), "utf8")).results[0];
    expect(main).toMatchObject({ wallMs: 3000, peakPssMB: 200, tests: { passed: 20 } });
    expect(main.workload.count).toBe(20);
    expect(main.workload.files).toEqual({
      "part1.test.ts": "native-dom1",
      "part2.test.ts": "native-dom2"
    });
  });

  it("merges parts that ran on different machines, recording each part's environment", () => {
    const root = mkdtempSync(join(tmpdir(), "merge-"));
    const machine = (cpu: string) => ({ cpu, cores: 4, memoryGB: 16 });
    const withEnvironment = (index: number, environment: string) => ({
      ...plan(index),
      environment,
      nodeVersion: environment === "a" ? "v26.13.1" : "v26.15.0",
      machine: machine(environment === "a" ? "AMD EPYC 7763" : "AMD EPYC 9V74")
    });
    const same = [1, 2].map((index) =>
      part(join(root, "same"), index, { "suite-n8n-plan.json": withEnvironment(index, "a") })
    );
    expect(mergeParts(join(root, "same-out"), same).mixedEnvironments).toBe(false);
    const sameOut = JSON.parse(readFileSync(join(root, "same-out", "suite-n8n-plan.json"), "utf8"));
    expect(sameOut).toMatchObject({ environment: "a", machine: machine("AMD EPYC 7763") });
    expect(sameOut.partEnvironments).toBeUndefined();

    const mixed = [2, 1].map((index) =>
      part(join(root, "mixed"), index, {
        "suite-n8n-plan.json": withEnvironment(index, index === 1 ? "a" : "b")
      })
    );
    expect(mergeParts(join(root, "mixed-out"), mixed).mixedEnvironments).toBe(true);
    const out = JSON.parse(readFileSync(join(root, "mixed-out", "suite-n8n-plan.json"), "utf8"));
    expect(out.partEnvironments).toEqual(["a", "b"]);
    expect(out.machine).toBeUndefined();
    expect(out.partMachines).toEqual([machine("AMD EPYC 7763"), machine("AMD EPYC 9V74")]);
    expect(out.environment).toMatch(/^[0-9a-f]{64}$/);
    expect(out.nodeVersion).toBeUndefined();
    expect(out.partNodeVersions).toEqual(["v26.13.1", "v26.15.0"]);
  });

  it("refuses parts that ran different plans or skip a part", () => {
    const root = mkdtempSync(join(tmpdir(), "merge-"));
    const one = part(root, 1, { "suite-n8n-plan.json": plan(1) });
    const other = part(root, 2, { "suite-n8n-plan.json": plan(2, 2, 5) });
    expect(() => mergeParts(join(root, "out"), [one, other])).toThrow(/different plans/);
    const third = part(root, 3, { "suite-n8n-plan.json": plan(1, 3) });
    expect(() => mergeParts(join(root, "out"), [third])).toThrow(/parts 1..3/);
  });
});
