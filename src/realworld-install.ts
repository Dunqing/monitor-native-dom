// Installs the packed native-dom packages outside the workspace for the
// real-world harness, the way users get them.
//
// Vitest imports environment modules through its module runner, which only
// leaves modules whose path contains /node_modules/ to Node. Loaded from the
// workspace, @native-dom/runtime resolves to packages/runtime/dist, so Vite
// transforms and evaluates all of it in every worker. On tldraw's editor tests
// that added about 3.5 s of environment time and 7% wall time.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  happyDomJestInstallRoot,
  installedNativeCore,
  nativeDomInstallRoot,
  nativeDomPackages,
  projectRoot,
  workspaceNativeCore
} from "./realworld-native-dom.js";

const packDirectory = mkdtempSync(join(tmpdir(), "native-dom-realworld-packs."));
try {
  for (const name of nativeDomPackages) {
    run("pnpm", ["--filter", name, "pack", "--pack-destination", packDirectory], projectRoot);
  }
  const tarballs = readdirSync(packDirectory)
    .filter((file) => file.endsWith(".tgz"))
    .map((file) => join(packDirectory, file));
  if (tarballs.length !== nativeDomPackages.length) {
    throw new Error(
      `Expected ${nativeDomPackages.length} packed packages, found ${tarballs.length}`
    );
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
      // The prebuilt platform packages are not published for this version;
      // the workspace binding is copied in below.
      "--omit=optional",
      ...tarballs
    ],
    nativeDomInstallRoot
  );

  // The native-core package ships no binding of its own, so copy the one the
  // workspace built.
  const bindings = readdirSync(workspaceNativeCore).filter((file) => file.endsWith(".node"));
  if (bindings.length === 0) {
    throw new Error(
      `No native binding in ${workspaceNativeCore}; build @native-dom/native-core first`
    );
  }
  for (const binding of bindings) {
    copyFileSync(join(workspaceNativeCore, binding), join(installedNativeCore, binding));
  }
  console.log(`installed native-dom into ${nativeDomInstallRoot}`);

  // happy-dom's Jest environment for Jest suites, with the workspace's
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
  rmSync(packDirectory, { recursive: true, force: true });
}

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
}
