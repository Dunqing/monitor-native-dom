// Where the real-world harness installs native-dom, and checks that the
// installed copy still matches the workspace build.
import { execFileSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("../../..", import.meta.url));
export const realworldRoot = process.env.NATIVE_DOM_REALWORLD_ROOT ?? "/tmp/native-dom-realworld";
export const nativeDomInstallRoot = join(realworldRoot, ".native-dom-install");
export const nativeDomPackages = [
  "@native-dom/native-core",
  "@native-dom/runtime",
  "@native-dom/vitest",
  "@native-dom/register",
  "@native-dom/jest-environment"
] as const;

export const installedModules = join(nativeDomInstallRoot, "node_modules");
export const installedNativeCore = join(installedModules, "@native-dom", "native-core");
export const installedRuntime = join(installedModules, "@native-dom", "runtime");
export const workspaceNativeCore = join(projectRoot, "packages", "native-core");
export const nativeDomVitestEnvironment = join(
  installedModules,
  "@native-dom",
  "vitest",
  "dist",
  "index.js"
);
export const nativeDomJestEnvironment = join(
  installedModules,
  "@native-dom",
  "jest-environment",
  "dist",
  "index.js"
);

/**
 * happy-dom's Jest environment, for Jest suites, installed with npm next to
 * the native-dom install at the version of the workspace's happy-dom, which
 * the Vitest suites' happy-dom runs use. It is kept out of the native-dom
 * install so that install holds only native-dom's packages.
 */
export const happyDomJestInstallRoot = join(realworldRoot, ".happy-dom-jest-install");
export const happyDomJestModules = join(happyDomJestInstallRoot, "node_modules");
export const happyDomJestEnvironment = join(
  happyDomJestModules,
  "@happy-dom",
  "jest-environment",
  "lib",
  "index.js"
);
// Its peer dependencies, which each suite brings with its Jest.
const happyDomJestPeers = [
  "@jest/environment",
  "@jest/fake-timers",
  "@jest/types",
  "jest-mock",
  "jest-util"
];

/**
 * Lists the differences between the installed packages' JavaScript and the
 * workspace build, which mean the install is stale. The binding is compared
 * separately, because check and test replace the workspace binding with a
 * debug build that must not be timed.
 */
export function staleInstalledFiles(): string[] {
  if (!existsSync(installedRuntime)) {
    return [`${nativeDomInstallRoot} is missing`];
  }
  const stale: string[] = [];
  for (const name of ["runtime", "vitest", "register", "jest-environment"]) {
    const installed = join(installedModules, "@native-dom", name, "dist");
    const workspace = join(projectRoot, "packages", name, "dist");
    const installedFiles = new Set(listJavaScript(installed));
    for (const file of listJavaScript(workspace)) {
      if (!installedFiles.has(file)) {
        stale.push(`@native-dom/${name}/dist/${file} is not installed`);
      } else if (!sameContents(join(installed, file), join(workspace, file))) {
        stale.push(`@native-dom/${name}/dist/${file} differs from the workspace build`);
      }
    }
  }
  return stale;
}

/**
 * Whether a binding was built with Cargo's debug profile. Debug builds enable
 * overflow checks, whose panic messages, such as "attempt to add with
 * overflow", end up in the binary; release builds leave them out. Unlike the
 * file size, this holds for release builds with large optional features, such
 * as stylo (about 13 MB), and does not depend on debug info being stripped.
 */
export function isDebugBinding(path: string): boolean {
  return fileIncludes(path, "attempt to add with overflow");
}

/**
 * The binding the installed @native-dom/runtime loads, and the optional Cargo
 * features it was built with, as known failures can name them: "stylo" and
 * "layout" add NativeDocument methods that the default build lacks.
 *
 * The binding is loaded in a child process. Loaded in the harness, it stays
 * mapped and initialized for the whole run, and the harness process is part
 * of the tree whose memory a run is measured by: with that and the file
 * buffers of the checks, the harness was 25-60 MB larger in native-dom runs
 * than in happy-dom or jsdom runs.
 */
export function inspectInstalledBinding(): { path: string; features: string[] } | undefined {
  const script = `
    const runtimeRequire = require("node:module").createRequire(process.argv[1]);
    const before = new Set(Object.keys(runtimeRequire.cache));
    const binding = runtimeRequire("@native-dom/native-core");
    const path = Object.keys(runtimeRequire.cache).find((file) => file.endsWith(".node") && !before.has(file));
    const prototype = binding.NativeDocument?.prototype ?? {};
    const features = [["stylo", "styloQueueSheet"], ["layout", "layoutBox"]]
      .filter(([, method]) => typeof prototype[method] === "function")
      .map(([feature]) => feature);
    process.stdout.write(JSON.stringify(path ? { path, features } : null));
  `;
  const output = execFileSync(
    process.execPath,
    ["-e", script, join(installedRuntime, "package.json")],
    {
      encoding: "utf8"
    }
  );
  return JSON.parse(output) ?? undefined;
}

/** Whether the workspace binding is a newer build than the installed one. */
export function bindingDiffersFrom(installedBinding: string) {
  const workspaceBinding = join(
    workspaceNativeCore,
    relative(installedNativeCore, installedBinding)
  );
  if (!existsSync(workspaceBinding) || isDebugBinding(workspaceBinding)) {
    return false;
  }
  return !sameContents(installedBinding, workspaceBinding);
}

/**
 * Gives a suite its own copy of the installed packages, next to a link to the
 * suite's own test runner package (vitest, or jest-environment-node for Jest
 * suites), and returns that copy's node_modules.
 *
 * Users install native-dom into the project, where the environment's
 * `vitest/...` imports resolve to the project's vitest. Vitest imports an
 * environment under node_modules through Node, which resolves those imports
 * from the environment's real path, so in forked workers the shared install,
 * which has no vitest, fails to load. The files are hard links, so a copy costs little and stays identical
 * to the checked install; a symlink would resolve back to the shared install.
 */
export function linkNativeDomForSuite(
  suiteName: string,
  suiteCwd: string,
  runnerPackage: "vitest" | "jest-environment-node" = "vitest"
): string {
  const modules = join(nativeDomInstallRoot, "suites", suiteName, "node_modules");
  rmSync(modules, { recursive: true, force: true });
  linkTree(join(installedModules, "@native-dom"), join(modules, "@native-dom"));
  const runner = findPackage(suiteCwd, runnerPackage);
  if (!runner) {
    throw new Error(`Could not find ${runnerPackage} from ${suiteCwd}`);
  }
  symlinkSync(runner, join(modules, runnerPackage), "dir");
  return modules;
}

/**
 * Gives a Jest suite its own copy of happy-dom's Jest environment, next to
 * links to the suite's own Jest packages that the environment takes as peer
 * dependencies, and returns that copy's node_modules. As with native-dom, the
 * files are hard links, so the peers resolve from the copy's real path.
 */
export function linkHappyDomJestForSuite(suiteName: string, suiteCwd: string): string {
  if (!existsSync(happyDomJestEnvironment)) {
    throw new Error(
      `${happyDomJestEnvironment} is missing; run pnpm --filter @native-dom/bench bench:real:install`
    );
  }
  const modules = happyDomJestSuiteModules(suiteName);
  rmSync(modules, { recursive: true, force: true });
  linkTree(happyDomJestModules, modules);
  for (const peer of happyDomJestPeers) {
    const target = findPackage(suiteCwd, peer);
    if (!target) {
      throw new Error(`Could not find ${peer} from ${suiteCwd}`);
    }
    const link = join(modules, peer);
    rmSync(link, { recursive: true, force: true });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, "dir");
  }
  return modules;
}

/** The node_modules of a suite's copy of happy-dom's Jest environment. */
export function happyDomJestSuiteModules(suiteName: string): string {
  return join(happyDomJestInstallRoot, "suites", suiteName, "node_modules");
}

/** Maps a path in the shared install to the same path in a suite's copy. */
export function suiteInstallPath(path: string, suiteModules: string): string {
  return path.startsWith(installedModules + "/")
    ? join(suiteModules, relative(installedModules, path))
    : path;
}

function linkTree(source: string, target: string): void {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isSymbolicLink()) {
      // npm links package binaries in node_modules/.bin.
      symlinkSync(readlinkSync(from), to);
    } else if (entry.isDirectory()) {
      linkTree(from, to);
    } else {
      try {
        linkSync(from, to);
      } catch {
        copyFileSync(from, to);
      }
    }
  }
}

export function findPackage(start: string, name: string): string | undefined {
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

function listJavaScript(directory: string, prefix = ""): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return listJavaScript(join(directory, entry.name), path);
    }
    return entry.name.endsWith(".js") && !entry.name.endsWith(".test.js") ? [path] : [];
  });
}

// Files are read in chunks, so comparing bindings doesn't keep 16 MB buffers
// in the harness while it measures a run.
const chunkBytes = 1 << 20;

function sameContents(left: string, right: string): boolean {
  if (statSync(left).size !== statSync(right).size) {
    return false;
  }
  const leftFd = openSync(left, "r");
  const rightFd = openSync(right, "r");
  try {
    const leftChunk = Buffer.allocUnsafe(chunkBytes);
    const rightChunk = Buffer.allocUnsafe(chunkBytes);
    for (let position = 0; ; position += chunkBytes) {
      const read = readSync(leftFd, leftChunk, 0, chunkBytes, position);
      if (read === 0) {
        return true;
      }
      if (readSync(rightFd, rightChunk, 0, read, position) !== read) {
        return false;
      }
      if (leftChunk.compare(rightChunk, 0, read, 0, read) !== 0) {
        return false;
      }
    }
  } finally {
    closeSync(leftFd);
    closeSync(rightFd);
  }
}

function fileIncludes(path: string, text: string): boolean {
  const needle = Buffer.from(text);
  // Each chunk starts with the previous chunk's last needle.length - 1 bytes,
  // so a match across a chunk boundary is found.
  const overlap = needle.length - 1;
  const chunk = Buffer.allocUnsafe(chunkBytes + overlap);
  const fd = openSync(path, "r");
  try {
    let kept = 0;
    for (let position = 0; ;) {
      const read = readSync(fd, chunk, kept, chunkBytes, position);
      if (read === 0) {
        return false;
      }
      const length = kept + read;
      if (chunk.subarray(0, length).includes(needle)) {
        return true;
      }
      position += read;
      kept = Math.min(overlap, length);
      chunk.copy(chunk, 0, length - kept, length);
    }
  } finally {
    closeSync(fd);
  }
}
