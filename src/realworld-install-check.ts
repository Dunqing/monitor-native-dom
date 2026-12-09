// Checks that the installed native-dom matches what it was installed from and which
// binding (profile and features) the runs load.

import { statSync } from "node:fs";
import {
  bindingDiffersFrom,
  inspectInstalledBinding,
  isDebugBinding,
  nativeDomInstallRoot,
  readInstallSource,
  staleInstalledFiles
} from "./realworld-native-dom.js";

// The binding that native-dom runs load, set once by loadNativeBinding before the
// first run; undefined when the run has no native-dom environment.
export let nativeBinding: NativeBinding | undefined;

export function loadNativeBinding(allowDebug: boolean, layout: boolean): void {
  nativeBinding = checkNativeBinding(allowDebug, layout);
}

export interface NativeBinding {
  path: string;
  bytes: number;
  profile: "release" | "debug";
  /** Optional Cargo features of the build; see inspectInstalledBinding. */
  features: string[];
  /** The native-dom commit the install came from, and whether its tree was dirty. */
  commit?: string;
  dirty?: boolean;
  /** The checkout or tarball directory it was installed from. */
  source?: string;
}

// The harness times native-dom installed from packed packages, as users get
// it (see realworld-install.ts), so first check that the install matches what
// it was installed from.
//
// It then checks the binding that the installed @native-dom/runtime loads. A
// debug build can be 30% slower on real suites, which is enough to reverse a
// comparison, so timings with it are refused unless explicitly allowed. See
// isDebugBinding for how a debug build is recognized. `layout` says whether the
// run turns layout on, for the log line; bench:browser leaves it out.
export function checkNativeBinding(allowDebug: boolean, layout?: boolean): NativeBinding {
  const stale = staleInstalledFiles();
  const installed = stale.length === 0 ? inspectInstalledBinding() : undefined;
  const path = installed?.path;
  if (path && bindingDiffersFrom(path)) {
    stale.push(`${path} differs from the release binding in ${readInstallSource()?.path}`);
  }
  if (stale.length > 0) {
    console.error(`The native-dom install in ${nativeDomInstallRoot} is stale:`);
    for (const problem of stale.slice(0, 5)) {
      console.error(`- ${problem}`);
    }
    console.error(
      "Reinstall it with `pnpm bench:real:install` (see realworld-install.ts for its sources)."
    );
    process.exit(1);
  }
  if (!path) {
    throw new Error("Could not locate the native-dom binding loaded by @native-dom/runtime");
  }
  const bytes = statSync(path).size;
  const source = readInstallSource();
  const binding: NativeBinding = {
    path,
    bytes,
    profile: isDebugBinding(path) ? "debug" : "release",
    features: installed?.features ?? [],
    commit: source?.commit,
    dirty: source?.dirty,
    source: source?.path
  };
  if (binding.profile === "debug") {
    console.error(debugBindingWarning(binding));
    if (!allowDebug) {
      console.error(
        "Rebuild it in the native-dom checkout with `pnpm --filter @native-dom/native-core build:native` and reinstall with `pnpm bench:real:install`, or pass --allow-debug-binding to run anyway."
      );
      process.exit(1);
    }
  } else {
    const features = binding.features.length > 0 ? `, ${binding.features.join("+")}` : "";
    const layoutState =
      layout !== undefined && binding.features.includes("layout")
        ? `, layout ${layout ? "on" : "off"}`
        : "";
    const commit = binding.commit
      ? `, ${binding.commit.slice(0, 10)}${binding.dirty ? " dirty" : ""}`
      : "";
    console.log(
      `native-dom binding: ${path} (${formatBytes(bytes)}, release${features}${layoutState}${commit})`
    );
  }
  return binding;
}

// Loads @native-dom/native-core as the installed runtime does and returns the
// binding file it picked.
export function debugBindingWarning(binding: NativeBinding): string {
  return [
    "",
    "!".repeat(72),
    `! native-dom binding is a DEBUG build (${formatBytes(binding.bytes)}): ${binding.path}`,
    "! Its timings are not comparable with happy-dom, jsdom, or the baselines.",
    "!".repeat(72)
  ].join("\n");
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
