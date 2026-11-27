// Where the real-world harness installs native-dom, and checks that the
// installed copy still matches the workspace build.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("../../..", import.meta.url));
export const realworldRoot = process.env.NATIVE_DOM_REALWORLD_ROOT ?? "/tmp/native-dom-realworld";
export const nativeDomInstallRoot = join(realworldRoot, ".native-dom-install");
export const nativeDomPackages = [
  "@native-dom/native-core",
  "@native-dom/runtime",
  "@native-dom/vitest"
] as const;

const installedModules = join(nativeDomInstallRoot, "node_modules");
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
export const nativeDomVitestLegacyEnvironment = join(
  installedModules,
  "@native-dom",
  "vitest",
  "dist",
  "legacy.js"
);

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
  for (const name of ["runtime", "vitest"]) {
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

/** Whether the workspace binding is a newer build than the installed one. */
export function bindingDiffersFrom(installedBinding: string, isDebug: (bytes: number) => boolean) {
  const workspaceBinding = join(
    workspaceNativeCore,
    relative(installedNativeCore, installedBinding)
  );
  if (!existsSync(workspaceBinding) || isDebug(statSync(workspaceBinding).size)) {
    return false;
  }
  return !sameContents(installedBinding, workspaceBinding);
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

function sameContents(left: string, right: string): boolean {
  return (
    statSync(left).size === statSync(right).size && readFileSync(left).equals(readFileSync(right))
  );
}
