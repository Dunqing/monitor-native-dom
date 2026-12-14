// Installs the packed native-dom packages for the real-world harness, the way
// users get them.
//
// Vitest imports environment modules through its module runner, which only
// leaves modules whose path contains /node_modules/ to Node. Loaded from a
// workspace, @native-dom/runtime resolves to packages/runtime/dist, so Vite
// transforms and evaluates all of it in every worker. On tldraw's editor tests
// that added about 3.5 s of environment time and 7% wall time.
//
// The packages come from one of:
//
//   bench:real:install --native-dom=<checkout>             a built native-dom checkout
//   bench:real:install --tarballs=<dir>                    a directory --pack wrote
//   bench:real:install --native-dom=<checkout> --pack=<dir> pack a checkout into <dir>, no install
//
// A packed directory holds the four package tarballs, the release binding
// (the native-core tarball ships none) and native-dom-source.json, which
// records the commit. The install records its source and the hashes of what
// it installed in native-dom-source.json, which realworld.ts checks before
// timing anything.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  checkoutCommit,
  happyDomJestInstallRoot,
  type InstallSource,
  installedFileHashes,
  installedNativeCore,
  installSourceFile,
  nativeDomInstallRoot,
  nativeDomPackages
} from "./realworld-native-dom.js";

const options = parseArguments(process.argv.slice(2));
const packDirectory =
  options.tarballs ?? options.pack ?? mkdtempSync(join(tmpdir(), "native-dom-realworld-packs."));
try {
  let source: InstallSource;
  if (options.tarballs) {
    const packed = JSON.parse(
      readFileSync(join(options.tarballs, "native-dom-source.json"), "utf8")
    ) as Partial<InstallSource>;
    source = {
      kind: "tarballs",
      path: options.tarballs,
      commit: packed.commit,
      dirty: packed.dirty,
      files: {}
    };
  } else {
    const checkout = options.nativeDom!;
    mkdirSync(packDirectory, { recursive: true });
    for (const file of readdirSync(packDirectory)) {
      if (/\.(tgz|node)$|^native-dom-source\.json$/.test(file)) {
        rmSync(join(packDirectory, file));
      }
    }
    for (const name of nativeDomPackages) {
      run("pnpm", ["--filter", name, "pack", "--pack-destination", packDirectory], checkout);
    }
    // The native-core package ships no binding of its own, so copy the one the
    // checkout built.
    const nativeCore = join(checkout, "packages", "native-core");
    const bindings = readdirSync(nativeCore).filter((file) => file.endsWith(".node"));
    if (bindings.length === 0) {
      throw new Error(`No native binding in ${nativeCore}; build @native-dom/native-core first`);
    }
    for (const binding of bindings) {
      copyFileSync(join(nativeCore, binding), join(packDirectory, binding));
    }
    source = { kind: "checkout", path: checkout, ...checkoutCommit(checkout), files: {} };
    if (options.pack) {
      writeFileSync(
        join(packDirectory, "native-dom-source.json"),
        `${JSON.stringify({ commit: source.commit, dirty: source.dirty }, null, 2)}\n`
      );
      console.log(
        `packed native-dom ${source.commit ?? ""}${source.dirty ? " (dirty)" : ""} into ${packDirectory}`
      );
      process.exit(0);
    }
  }
  const tarballs = readdirSync(packDirectory)
    .filter((file) => file.endsWith(".tgz"))
    .map((file) => join(packDirectory, file));
  if (tarballs.length !== nativeDomPackages.length) {
    throw new Error(
      `Expected ${nativeDomPackages.length} packed packages in ${packDirectory}, found ${tarballs.length}`
    );
  }
  const bindings = readdirSync(packDirectory).filter((file) => file.endsWith(".node"));
  if (bindings.length === 0) {
    throw new Error(`No native binding in ${packDirectory}`);
  }
  rmSync(nativeDomInstallRoot, { recursive: true, force: true });
  mkdirSync(nativeDomInstallRoot, { recursive: true });
  writeFileSync(join(nativeDomInstallRoot, "package.json"), '{ "private": true }\n');
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      // vitest is a peer dependency; each suite brings its own.
      "--legacy-peer-deps",
      // Keep the runtime's optional canvas backend, as in a consumer install.
      // The local native-core binding copied below takes precedence over a prebuild.
      "--include=optional",
      ...tarballs
    ],
    nativeDomInstallRoot
  );

  for (const binding of bindings) {
    copyFileSync(join(packDirectory, binding), join(installedNativeCore, binding));
  }
  source.files = installedFileHashes();
  writeFileSync(installSourceFile, `${JSON.stringify(source, null, 2)}\n`);
  console.log(
    `installed native-dom ${source.commit ?? ""}${source.dirty ? " (dirty)" : ""} from ${source.path} into ${nativeDomInstallRoot}`
  );

  // happy-dom's Jest environment for Jest suites, with the harness's
  // happy-dom, so Jest and Vitest suites time the same happy-dom. Its Jest
  // peers come from each suite (linkHappyDomJestForSuite).
  const happyDomVersion = (
    JSON.parse(
      readFileSync(createRequire(import.meta.url).resolve("happy-dom/package.json"), "utf8")
    ) as { version: string }
  ).version;
  rmSync(happyDomJestInstallRoot, { recursive: true, force: true });
  mkdirSync(happyDomJestInstallRoot, { recursive: true });
  writeFileSync(join(happyDomJestInstallRoot, "package.json"), '{ "private": true }\n');
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      "--legacy-peer-deps",
      `happy-dom@${happyDomVersion}`,
      `@happy-dom/jest-environment@${happyDomVersion}`
    ],
    happyDomJestInstallRoot
  );
  console.log(
    `installed happy-dom ${happyDomVersion}'s Jest environment into ${happyDomJestInstallRoot}`
  );
} finally {
  if (!options.tarballs && !options.pack) {
    rmSync(packDirectory, { recursive: true, force: true });
  }
}

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
}

function parseArguments(args: string[]): { nativeDom?: string; tarballs?: string; pack?: string } {
  let nativeDom: string | undefined;
  let tarballs: string | undefined;
  let pack: string | undefined;
  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    const [name, value] = arg.split(/=(.*)/s, 2);
    if (!value) {
      throw new Error(`Unknown or incomplete option ${arg}`);
    }
    if (name === "--native-dom") {
      nativeDom = resolve(value);
    } else if (name === "--tarballs") {
      tarballs = resolve(value);
    } else if (name === "--pack") {
      pack = resolve(value);
    } else {
      throw new Error(`Unknown option ${arg}`);
    }
  }
  if (Boolean(nativeDom) === Boolean(tarballs)) {
    throw new Error(
      "Pass the packages' source: --native-dom=<built checkout> or --tarballs=<dir from --pack>"
    );
  }
  if (tarballs && pack) {
    throw new Error("--tarballs and --pack exclude each other");
  }
  if (tarballs && !existsSync(join(tarballs, "native-dom-source.json"))) {
    throw new Error(`${tarballs} has no native-dom-source.json; write it with --pack`);
  }
  return { nativeDom, tarballs, pack };
}
