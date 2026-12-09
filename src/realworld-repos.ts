// The pinned checkouts of benchmarks/realworld-repos.json.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { projectRoot, realworldRoot } from "./realworld-native-dom.js";

export interface RealworldRepo {
  /** The checkout's directory under the real-world root. */
  dir: string;
  url: string;
  /** The full commit it is pinned to. */
  commit: string;
  /** Git-hosted dependencies, cloned under <root>/deps/<dir>. */
  deps?: { dir: string; url: string; commit: string }[];
}

export function readRealworldRepos(): RealworldRepo[] {
  const file = join(projectRoot, "benchmarks", "realworld-repos.json");
  return (JSON.parse(readFileSync(file, "utf8")) as { repos: RealworldRepo[] }).repos;
}

/**
 * The checkout a suite's directory is in, with the commit it is at and
 * whether that is the pinned one. Undefined for a directory outside the
 * real-world root.
 */
export function suiteCheckout(
  cwd: string,
  repos: RealworldRepo[]
): { dir: string; commit?: string; pinned: boolean } | undefined {
  const path = relative(realworldRoot, cwd);
  if (path.startsWith("..")) {
    return undefined;
  }
  const dir = path.split(sep)[0];
  const repo = repos.find((candidate) => candidate.dir === dir);
  const commit = headOf(join(realworldRoot, dir));
  return { dir, commit, pinned: repo !== undefined && repo.commit === commit };
}

/** The commit checked out in a git directory, or undefined when it isn't one. */
export function headOf(directory: string): string | undefined {
  try {
    return execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return undefined;
  }
}
