import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { analyzeOwnCost, isJestPackage, packageClosure } from "./realworld-own-cost.js";

const lib = "/repo/node_modules/dom-lib";
const runner = "file:///repo/node_modules/vitest/dist/runner.js";
const app = "file:///repo/src/app.test.js";

// Profile pids are above Linux's PID_MAX_LIMIT (4194304), so no process has them: the
// analysis waits for marked workers that are still running.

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

test("counts a vm pool's setupVM as environment setup, not DOM work", () => {
  // In vm pools Vitest calls loadEnvironment, then the environment's setupVM. A cached
  // loadEnvironment is too short to be sampled, so setupVM itself must open the setup window.
  const vm = "file:///repo/node_modules/vitest/dist/chunks/vm.js";
  const profile = profileOf({
    name: "(root)",
    url: "",
    children: [
      {
        name: "runBaseTests",
        url: runner,
        ms: 1,
        children: [{ name: "a", url: `file://${lib}/a.js`, ms: 2 }]
      },
      {
        name: "setupVM",
        url: vm,
        ms: 3,
        children: [{ name: "Window", url: `file://${lib}/window.js`, ms: 40 }]
      },
      {
        name: "runTest",
        url: runner,
        ms: 1,
        children: [{ name: "b", url: `file://${lib}/b.js`, ms: 5 }]
      }
    ]
  });
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  writeFileSync(join(directory, "worker.cpuprofile"), JSON.stringify(profile));

  const result = analyzeOwnCost(directory, [lib]);
  expect(result.domCpuMs).toBeCloseTo(2 + 5);
  expect(result.environmentSetupCpuMs).toBeCloseTo(3 + 40);
});

test("charges a Jest environment's lifecycle whole and the library's frames elsewhere", () => {
  const environment = "/repo/node_modules/dom-environment";
  const jestRunner = "file:///repo/node_modules/jest-runner/build/testWorker.js";
  const circus = "file:///repo/node_modules/jest-circus/build/runner.js";
  const profile = profileOf({
    name: "(root)",
    url: "",
    children: [
      {
        name: "runTestInternal",
        url: jestRunner,
        ms: 1,
        children: [
          // Constructing the environment: its own frames, the vm context
          // (native code) and the library it loads all count.
          {
            name: "DomEnvironment",
            url: `file://${environment}/index.js`,
            ms: 2,
            children: [
              { name: "createContext", url: "node:vm", ms: 3 },
              { name: "Window", url: `file://${lib}/window.js`, ms: 4 }
            ]
          },
          {
            name: "jestAdapter",
            url: circus,
            ms: 5,
            children: [
              {
                name: "test",
                url: app,
                ms: 100,
                children: [
                  {
                    name: "setAttribute",
                    url: `file://${lib}/element.js`,
                    ms: 6,
                    children: [{ name: "napi", url: "", ms: 7 }]
                  }
                ]
              }
            ]
          }
        ]
      },
      // An async continuation of the environment's setup, without
      // runTestInternal on the stack.
      {
        name: "processTicksAndRejections",
        url: "node:internal/process/task_queues",
        children: [
          {
            name: "setup",
            url: `file://${environment}/index.js`,
            ms: 8,
            children: [{ name: "createWindow", url: `file://${lib}/window.js`, ms: 9 }]
          }
        ]
      }
    ]
  });
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  writeFileSync(join(directory, "worker.cpuprofile"), JSON.stringify(profile));

  const result = analyzeOwnCost(directory, [lib, environment], [environment]);
  expect(result.workerProfiles).toBe(1);
  expect(result.environmentCpuMs).toBeCloseTo(2 + 3 + 4 + 8 + 9);
  expect(result.domCpuMs).toBeCloseTo(6 + 7);
  expect(result.domSelfCpuMs).toBeCloseTo(6);
  expect(result.environmentSetupCpuMs).toBe(0);
});

test("counts the Vitest workers the preload marked, whatever their frames, and reports lost profiles", () => {
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  // A short worker whose samples missed every runner frame.
  writeFileSync(
    join(directory, "CPU.20261130.090052.4194401.0.001.cpuprofile"),
    JSON.stringify(
      profileOf({ name: "(root)", url: "", children: [{ name: "parse", url: lib, ms: 10 }] })
    )
  );
  // The main process, which has a runner-named frame of its own.
  writeFileSync(
    join(directory, "CPU.20261130.090052.4194400.0.001.cpuprofile"),
    JSON.stringify(
      profileOf({ name: "(root)", url: "", children: [{ name: "runFiles", url: runner, ms: 50 }] })
    )
  );
  writeFileSync(join(directory, "4194401.vitest-worker"), "");
  writeFileSync(join(directory, "4194402.vitest-worker"), "");

  const result = analyzeOwnCost(directory, [lib]);
  expect(result.workerProfiles).toBe(1);
  expect(result.workerCpuMs).toBeCloseTo(10);
  expect(result.missingWorkerProfiles).toBe(1);
});

test("counts every rotated chunk of a marked Jest worker and reports a worker that wrote none", () => {
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  const jestRunner = "file:///repo/node_modules/jest-runner/build/testWorker.js";
  const chunk = (name: string, root: Frame) =>
    writeFileSync(join(directory!, name), JSON.stringify(profileOf(root)));
  // Two chunks of one worker: the second's samples missed jest-runner's frames.
  chunk("CPU.1764752400000.0000.4194401.0.001.cpuprofile", {
    name: "(root)",
    url: "",
    children: [
      {
        name: "runTestInternal",
        url: jestRunner,
        children: [{ name: "parse", url: `file://${lib}/parse.js`, ms: 10 }]
      }
    ]
  });
  chunk("CPU.1764752400000.0001.4194401.0.001.cpuprofile", {
    name: "(root)",
    url: "",
    children: [{ name: "parse", url: `file://${lib}/parse.js`, ms: 20 }]
  });
  // Jest's main process, not marked and running no test file.
  chunk("CPU.1764752399000.0000.4194400.0.001.cpuprofile", {
    name: "(root)",
    url: "",
    children: [
      { name: "scheduleTests", url: "file:///repo/node_modules/@jest/core/build/index.js", ms: 50 }
    ]
  });
  writeFileSync(join(directory, "4194401.jest-worker"), "");
  writeFileSync(join(directory, "4194402.jest-worker"), "");

  const result = analyzeOwnCost(directory, [lib]);
  expect(result.workerProfiles).toBe(2);
  expect(result.workerCpuMs).toBeCloseTo(30);
  expect(result.domCpuMs).toBeCloseTo(30);
  expect(result.missingWorkerProfiles).toBe(1);
});

test("skips a truncated profile and counts it as a worker's when it may be one", () => {
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  const worker = JSON.stringify(
    profileOf({ name: "(root)", url: "", children: [{ name: "runFiles", url: runner, ms: 10 }] })
  );
  const truncated = worker.slice(0, worker.indexOf("runFiles") + 3);
  writeFileSync(join(directory, "CPU.20261130.090052.4194401.0.001.cpuprofile"), worker);
  // A worker and the main process killed while writing their profiles.
  writeFileSync(join(directory, "CPU.20261130.090052.4194402.0.001.cpuprofile"), truncated);
  writeFileSync(join(directory, "CPU.20261130.090052.4194400.0.001.cpuprofile"), truncated);
  writeFileSync(join(directory, "4194401.vitest-worker"), "");
  writeFileSync(join(directory, "4194402.vitest-worker"), "");

  const result = analyzeOwnCost(directory, [lib]);
  expect(result.workerProfiles).toBe(1);
  expect(result.workerCpuMs).toBeCloseTo(10);
  expect([...result.unreadableProfiles].sort()).toEqual([
    "CPU.20261130.090052.4194400.0.001.cpuprofile",
    "CPU.20261130.090052.4194402.0.001.cpuprofile"
  ]);
  expect(result.unreadableWorkerProfiles).toBe(1);
  expect(result.missingWorkerProfiles).toBe(0);

  // Without worker markers (Jest), any unreadable profile may be a worker's.
  rmSync(join(directory, "4194401.vitest-worker"));
  rmSync(join(directory, "4194402.vitest-worker"));
  expect(analyzeOwnCost(directory, [lib]).unreadableWorkerProfiles).toBe(2);
});

test("stops a package closure at the names it skips", () => {
  directory = mkdtempSync(join(tmpdir(), "own-cost-"));
  const write = (path: string, dependencies: Record<string, string>) => {
    mkdirSync(join(directory!, path), { recursive: true });
    writeFileSync(join(directory!, path, "package.json"), JSON.stringify({ dependencies }));
  };
  write("node_modules/env", { lib: "1", "jest-environment-node": "1" });
  write("node_modules/lib", {});
  write("node_modules/jest-environment-node", { "jest-util": "1" });
  write("node_modules/jest-util", {});
  const root = realpathSync(directory);
  expect(packageClosure([join(directory, "node_modules/env")], isJestPackage)).toEqual([
    join(root, "node_modules/env"),
    join(root, "node_modules/lib")
  ]);
});
