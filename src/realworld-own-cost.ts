// Attributes the CPU time of a real-world run's Vitest workers to the DOM
// library, from the V8 profiles `--cpu-prof` writes for every process.
//
// A DOM library's own cost (docs/design/defaults.md, "Performance targets") is
// Vitest's summed environment setup time plus the on-CPU time the library
// spends itself: samples whose nearest JavaScript frame is the library's, which
// includes the native code and Node builtins it calls but not the test and app
// callbacks it runs from its timers, microtasks and event dispatch. Environment
// setup is the time Vitest
// reports as `environmentLoad`, measured around `setupBaseEnvironment`, so DOM
// samples taken during it are left out here: they are already in the setup
// time. Setup awaits module loading and the environment's own promises, whose
// continuations run without `setupBaseEnvironment` on the stack, so setup is
// found by time instead: in each worker, from its start or from a sample under
// `setupBaseEnvironment` or `loadEnvironment` until the first sample under the
// test runner.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface OwnCostProfile {
  /** Worker profiles read: profiles of processes that ran a test file. */
  workerProfiles: number;
  /** On-CPU time of those workers: every sample but "(idle)". */
  workerCpuMs: number;
  /** On-CPU time before the test runner starts: worker startup and environment setup. */
  environmentSetupCpuMs: number;
  /**
   * On-CPU time of samples whose nearest JavaScript frame is the DOM
   * library's, outside environment setup: the library's own frames and the
   * native code and Node builtins they call. Callbacks the library runs, such
   * as timers, event listeners and observers, count for their own code. This
   * is the profiled part of own cost.
   */
  domCpuMs: number;
  /** The part of domCpuMs in the library's own JavaScript frames, without the native code and builtins they call. */
  domSelfCpuMs: number;
  /**
   * On-CPU time of samples with a DOM-library frame anywhere on the stack,
   * outside environment setup, for reference. It also counts the callbacks
   * the library runs, so it charges test and app code to the library.
   */
  domStackCpuMs: number;
  /** DOM-library samples, as domCpuMs counts them, during environment setup, for reference. */
  domInEnvironmentSetupCpuMs: number;
}

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string };
  children?: number[];
}

interface CpuProfile {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
}

/**
 * Directories of the DOM library's packages: the given package and the
 * closure of its `dependencies`, as Node resolves them from each package.
 */
export function packageClosure(roots: string[]): string[] {
  const seen = new Set<string>();
  const queue = roots.map((root) => realpathSync(root));
  while (queue.length > 0) {
    const directory = queue.pop()!;
    if (seen.has(directory)) {
      continue;
    }
    seen.add(directory);
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      const found = findPackageFrom(directory, name);
      if (found) {
        queue.push(found);
      }
    }
  }
  return [...seen].sort();
}

function findPackageFrom(start: string, name: string): string | undefined {
  for (let directory = start; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) {
      return realpathSync(candidate);
    }
    if (dirname(directory) === directory) {
      return undefined;
    }
  }
}

export function analyzeOwnCost(profileDirectory: string, libraryDirs: string[]): OwnCostProfile {
  const prefixes = libraryDirs.map((directory) => `${directory}/`);
  const urlCache = new Map<string, boolean>();
  const isLibrary = (url: string): boolean => {
    let cached = urlCache.get(url);
    if (cached === undefined) {
      const path = urlPath(url);
      cached = path !== undefined && prefixes.some((prefix) => path.startsWith(prefix));
      urlCache.set(url, cached);
    }
    return cached;
  };

  const total: OwnCostProfile = {
    workerProfiles: 0,
    workerCpuMs: 0,
    environmentSetupCpuMs: 0,
    domCpuMs: 0,
    domSelfCpuMs: 0,
    domStackCpuMs: 0,
    domInEnvironmentSetupCpuMs: 0
  };
  for (const file of readdirSync(profileDirectory)) {
    if (!file.endsWith(".cpuprofile")) {
      continue;
    }
    const profile = JSON.parse(readFileSync(join(profileDirectory, file), "utf8")) as CpuProfile;
    addProfile(total, profile, isLibrary);
  }
  return total;
}

// Per node: whether a library frame is on its stack, whether it runs under
// Vitest's environment setup or under the test runner, and whether its
// nearest JavaScript frame is the library's.
const LIBRARY = 1;
const ENVIRONMENT_SETUP = 2;
const RUNNER = 4;
const LIBRARY_SELF = 8;

const environmentSetupFunctions = new Set(["setupBaseEnvironment", "loadEnvironment"]);
// @vitest/runner's entry points for collecting and running a file.
const runnerFunctions = new Set([
  "runBaseTests",
  "startTests",
  "collectTests",
  "runFiles",
  "runSuite",
  "runTest",
  "callSuiteHook"
]);

function addProfile(
  total: OwnCostProfile,
  profile: CpuProfile,
  isLibrary: (url: string) => boolean
): void {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map<number, number>();
  let worker = false;
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      parent.set(child, node.id);
    }
    if (node.callFrame.functionName === "runBaseTests") {
      worker = true;
    }
  }
  // The pnpm and Vitest main processes run no test file.
  if (!worker) {
    return;
  }

  const flags = new Map<number, number>();
  const flagsOf = (id: number): number => {
    const known = flags.get(id);
    if (known !== undefined) {
      return known;
    }
    // Walk up to the nearest node with known flags, then fill in downwards.
    const path: number[] = [];
    let current: number | undefined = id;
    while (current !== undefined && !flags.has(current)) {
      path.push(current);
      current = parent.get(current);
    }
    let inherited = current === undefined ? 0 : flags.get(current)!;
    for (let index = path.length - 1; index >= 0; index--) {
      const node = byId.get(path[index])!;
      const { functionName, url } = node.callFrame;
      let value = inherited;
      if (isLibrary(url)) {
        value |= LIBRARY;
      }
      if (/vitest/.test(url)) {
        if (environmentSetupFunctions.has(functionName)) {
          value |= ENVIRONMENT_SETUP;
        } else if (runnerFunctions.has(functionName)) {
          value |= RUNNER;
        }
      }
      if (isUserland(url)) {
        value = (value & ~LIBRARY_SELF) | (isLibrary(url) ? LIBRARY_SELF : 0);
      }
      flags.set(path[index], value);
      inherited = value;
    }
    return flags.get(id)!;
  };

  total.workerProfiles++;
  const { samples, timeDeltas } = profile;
  // Samples are in time order.
  let inSetup = true;
  for (let index = 0; index < samples.length; index++) {
    // A sample lasts until the next one.
    const ms = (timeDeltas[index + 1] ?? 0) / 1000;
    const node = byId.get(samples[index]);
    if (!node || node.callFrame.functionName === "(idle)") {
      continue;
    }
    total.workerCpuMs += ms;
    const value = flagsOf(node.id);
    if (value & ENVIRONMENT_SETUP) {
      inSetup = true;
    } else if (value & RUNNER) {
      inSetup = false;
    }
    if (inSetup) {
      total.environmentSetupCpuMs += ms;
      if (value & LIBRARY_SELF) {
        total.domInEnvironmentSetupCpuMs += ms;
      }
      continue;
    }
    if (value & LIBRARY) {
      total.domStackCpuMs += ms;
    }
    if (value & LIBRARY_SELF) {
      total.domCpuMs += ms;
      if (isLibrary(node.callFrame.url)) {
        total.domSelfCpuMs += ms;
      }
    }
  }
}

// A frame from a file, as opposed to native code, V8 builtins and Node's own
// modules, whose time belongs to whoever called them.
function isUserland(url: string): boolean {
  return url.startsWith("file://") || url.startsWith("/");
}

function urlPath(url: string): string | undefined {
  if (url.startsWith("file://")) {
    try {
      return fileURLToPath(url.replace(/[?#].*$/, ""));
    } catch {
      return undefined;
    }
  }
  return url.startsWith("/") ? url : undefined;
}
