// Where the real-world harness installs native-dom, and checks that the
// installed copy still matches what it was installed from.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("..", import.meta.url));
export const realworldRoot = process.env.NATIVE_DOM_REALWORLD_ROOT ?? "/tmp/native-dom-realworld";
// NATIVE_DOM_REALWORLD_INSTALL selects another install, so one set of checkouts can run two
// builds in turn (realworld-paired.ts).
export const nativeDomInstallRoot =
  process.env.NATIVE_DOM_REALWORLD_INSTALL ?? join(realworldRoot, ".native-dom-install");
export const nativeDomPackages = [
  "@native-dom/native-core",
  "@native-dom/runtime",
  "@native-dom/vitest",
  "@native-dom/jest-environment"
] as const;

export const installedModules = join(nativeDomInstallRoot, "node_modules");
export const installedNativeCore = join(installedModules, "@native-dom", "native-core");
export const installedRuntime = join(installedModules, "@native-dom", "runtime");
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
 * the native-dom install at the version of the harness's happy-dom, which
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
 * Where an install came from (see realworld-install.ts), with the hashes of
 * the files it installed: the packages' JavaScript and the binding.
 */
export interface InstallSource {
  kind: "checkout" | "tarballs";
  path: string;
  commit?: string;
  dirty?: boolean;
  files: Record<string, string>;
}

export const installSourceFile = join(nativeDomInstallRoot, "native-dom-source.json");

export function readInstallSource(): InstallSource | undefined {
  return existsSync(installSourceFile)
    ? (JSON.parse(readFileSync(installSourceFile, "utf8")) as InstallSource)
    : undefined;
}

/** The commit of a native-dom checkout, and whether tracked files changed. */
export function checkoutCommit(checkout: string): { commit?: string; dirty?: boolean } {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", checkout, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      }).trim();
    return {
      commit: git(["rev-parse", "HEAD"]),
      dirty: git(["status", "--porcelain", "--untracked-files=no"]) !== ""
    };
  } catch {
    return {};
  }
}

const installedJavaScriptPackages = ["runtime", "vitest", "jest-environment"];

/** Hashes of the installed packages' JavaScript and bindings, by path in node_modules. */
export function installedFileHashes(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of installedJavaScriptPackages) {
    const dist = join(installedModules, "@native-dom", name, "dist");
    for (const file of listJavaScript(dist)) {
      files[`@native-dom/${name}/dist/${file}`] = hashFile(join(dist, file));
    }
  }
  for (const file of readdirSync(installedNativeCore).filter((name) => name.endsWith(".node"))) {
    files[`@native-dom/native-core/${file}`] = hashFile(join(installedNativeCore, file));
  }
  return files;
}

/**
 * Lists what makes the install stale: files changed since it was installed,
 * and, for an install from a checkout, differences between the installed
 * packages' JavaScript and that checkout's build. The binding is compared with
 * the checkout's separately (bindingDiffersFrom), because check and test
 * replace a checkout's binding with a debug build that must not be timed.
 */
export function staleInstalledFiles(): string[] {
  if (!existsSync(installedRuntime)) {
    return [`${nativeDomInstallRoot} is missing`];
  }
  const source = readInstallSource();
  if (!source) {
    return [`${installSourceFile} is missing`];
  }
  const stale: string[] = [];
  const installed = installedFileHashes();
  for (const [file, hash] of Object.entries(source.files)) {
    if (installed[file] !== hash) {
      stale.push(`${file} changed since it was installed`);
    }
  }
  for (const file of Object.keys(installed)) {
    if (!(file in source.files)) {
      stale.push(`${file} was added after the install`);
    }
  }
  if (source.kind !== "checkout") {
    return stale;
  }
  for (const name of installedJavaScriptPackages) {
    const installedDist = join(installedModules, "@native-dom", name, "dist");
    const checkoutDist = join(source.path, "packages", name, "dist");
    const installedFiles = new Set(listJavaScript(installedDist));
    for (const file of listJavaScript(checkoutDist)) {
      if (!installedFiles.has(file)) {
        stale.push(`@native-dom/${name}/dist/${file} is not installed`);
      } else if (!sameContents(join(installedDist, file), join(checkoutDist, file))) {
        stale.push(`@native-dom/${name}/dist/${file} differs from the build in ${source.path}`);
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

/**
 * Whether the checkout the install came from has a newer release binding than
 * the installed one. An install from tarballs has nothing to compare with.
 */
export function bindingDiffersFrom(installedBinding: string): boolean {
  const source = readInstallSource();
  if (source?.kind !== "checkout") {
    return false;
  }
  const checkoutBinding = join(
    source.path,
    "packages",
    "native-core",
    relative(installedNativeCore, installedBinding)
  );
  if (!existsSync(checkoutBinding) || isDebugBinding(checkoutBinding)) {
    return false;
  }
  return !sameContents(installedBinding, checkoutBinding);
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
  runnerPackages: string | string[] = "vitest"
): string {
  const modules = join(nativeDomInstallRoot, "suites", suiteName, "node_modules");
  rmSync(modules, { recursive: true, force: true });
  linkTree(join(installedModules, "@native-dom"), join(modules, "@native-dom"));
  const found: string[] = [];
  for (const name of typeof runnerPackages === "string" ? [runnerPackages] : runnerPackages) {
    // A package the suite doesn't depend on directly, such as @vitest/browser
    // under @vitest/browser-playwright, resolves from the ones found before it.
    const runner =
      findPackage(suiteCwd, name) ??
      found.map((directory) => findPackage(directory, name)).find(Boolean);
    if (!runner) {
      throw new Error(`Could not find ${name} from ${suiteCwd}`);
    }
    found.push(runner);
    mkdirSync(dirname(join(modules, name)), { recursive: true });
    symlinkSync(runner, join(modules, name), "dir");
  }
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
    throw new Error(`${happyDomJestEnvironment} is missing; run pnpm bench:real:install`);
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

function hashFile(path: string): string {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(chunkBytes);
  const fd = openSync(path, "r");
  try {
    for (let position = 0; ;) {
      const read = readSync(fd, chunk, 0, chunkBytes, position);
      if (read === 0) {
        return hash.digest("hex");
      }
      hash.update(chunk.subarray(0, read));
      position += read;
    }
  } finally {
    closeSync(fd);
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
