import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { analyzeOwnCost } from "./realworld-own-cost.js";

const lib = "/repo/node_modules/dom-lib";
const runner = "file:///repo/node_modules/vitest/dist/runner.js";
const app = "file:///repo/src/app.test.js";

interface Frame {
  name: string;
  url: string;
  /** On-CPU milliseconds sampled with this frame on top. */
  ms?: number;
  children?: Frame[];
}

// Builds a profile with one sample per frame that has `ms`, in tree order.
function profileOf(root: Frame): object {
  const nodes: object[] = [];
  const samples: number[] = [];
  const timeDeltas: number[] = [0];
  const add = (frame: Frame): number => {
    const id = nodes.length + 1;
    const node = {
      id,
      callFrame: { functionName: frame.name, url: frame.url },
      children: [] as number[]
    };
    nodes.push(node);
    if (frame.ms) {
      samples.push(id);
      timeDeltas.push(frame.ms * 1000);
    }
    node.children = (frame.children ?? []).map(add);
    return id;
  };
  add(root);
  return { nodes, samples, timeDeltas: timeDeltas.slice(0, samples.length + 1) };
}

let directory: string | undefined;
afterEach(() => {
  if (directory) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("charges the library's own frames and native code, not the callbacks it runs", () => {
  const userCallback = (ms: number, children: Frame[] = []): Frame => ({
    name: "callback",
    url: app,
    ms,
    children
  });
  const profile = profileOf({
    name: "(root)",
    url: "",
    children: [
      {
        name: "runBaseTests",
        url: runner,
        ms: 1,
        children: [
          // A timer, an event dispatch and an observer, each running a user callback.
          {
            name: "runTimer",
            url: `file://${lib}/timers.js`,
            ms: 2,
            children: [userCallback(100)]
          },
          {
            name: "dispatchEvent",
            url: `file://${lib}/events.js`,
            ms: 3,
            children: [
              // Native code the library calls counts for the library.
              { name: "nativeDispatch", url: "", ms: 4 },
              // The callback calls back into the library, which counts.
              userCallback(200, [
                {
                  name: "setAttribute",
                  url: `file://${lib}/element.js`,
                  ms: 5,
                  children: [{ name: "napi", url: "", ms: 6 }]
                }
              ])
            ]
          },
          {
            name: "notify",
            url: `${lib}/observers.js`,
            ms: 7,
            children: [{ name: "", url: "node:internal/timers", children: [userCallback(300)] }]
          }
        ]
      }
    ]
  });
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  // A process that ran no test file is skipped.
  writeFileSync(
    join(directory, "main.cpuprofile"),
    JSON.stringify(profileOf({ name: "(root)", url: "", ms: 50 }))
  );
  writeFileSync(join(directory, "worker.cpuprofile"), JSON.stringify(profile));

  const result = analyzeOwnCost(directory, [lib]);
  expect(result.workerProfiles).toBe(1);
  expect(result.workerCpuMs).toBeCloseTo(628);
  expect(result.domCpuMs).toBeCloseTo(2 + 3 + 4 + 5 + 6 + 7);
  expect(result.domSelfCpuMs).toBeCloseTo(2 + 3 + 5 + 7);
  expect(result.domStackCpuMs).toBeCloseTo(627);
  expect(result.environmentSetupCpuMs).toBe(0);
});
