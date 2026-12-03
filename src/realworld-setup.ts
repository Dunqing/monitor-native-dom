// Clones the real-world suites' checkouts at their pinned commits and sets
// them up:
//
//   bench:real:setup                 every checkout in benchmarks/realworld-repos.json
//   bench:real:setup <dir> [<dir>]   those checkouts (see --list)
//   bench:real:setup --force ...     set up again even when already set up
//
// Each checkout is cloned under $NATIVE_DOM_REALWORLD_ROOT/<dir>, its deps
// under $NATIVE_DOM_REALWORLD_ROOT/deps/<dir>, and then
// benchmarks/realworld-setup/<dir>.sh runs in it with bash -euo pipefail and
// ROOT and DEPS set. A checkout whose commit and setup script are unchanged
// since its last successful setup is skipped.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot, realworldRoot } from "./realworld-native-dom.js";
import { type RealworldRepo, readRealworldRepos } from "./realworld-repos.js";

const args = process.argv.slice(2);
const force = args.includes("--force");
const repos = readRealworldRepos();
if (args.includes("--list")) {
  for (const repo of repos) {
    console.log(`${repo.dir.padEnd(16)} ${repo.url} ${repo.commit.slice(0, 10)}`);
  }
  process.exit(0);
}
const names = args.filter((arg) => !arg.startsWith("--"));
const unknown = names.filter((name) => !repos.some((repo) => repo.dir === name));
if (unknown.length > 0) {
  throw new Error(
    `Unknown checkout ${unknown.join(", ")}; known: ${repos.map((repo) => repo.dir).join(", ")}`
  );
}
const selected = names.length > 0 ? repos.filter((repo) => names.includes(repo.dir)) : repos;

const deps = join(realworldRoot, "deps");
const markers = join(realworldRoot, ".setup");
mkdirSync(markers, { recursive: true });
for (const repo of selected) {
  setUp(repo);
}

function setUp(repo: RealworldRepo): void {
  const script = join(projectRoot, "benchmarks", "realworld-setup", `${repo.dir}.sh`);
  const scriptText = readFileSync(script, "utf8");
  const stamp = createHash("sha256").update(JSON.stringify(repo)).update(scriptText).digest("hex");
  const marker = join(markers, `${repo.dir}.json`);
  const checkout = join(realworldRoot, repo.dir);
  if (!force && existsSync(marker) && existsSync(checkout)) {
    const previous = JSON.parse(readFileSync(marker, "utf8")) as { stamp: string };
    if (previous.stamp === stamp && headOf(checkout) === repo.commit) {
      console.log(`${repo.dir}: set up at ${repo.commit.slice(0, 10)}, skipped`);
      return;
    }
  }
  console.log(`${repo.dir}: cloning ${repo.url} at ${repo.commit.slice(0, 10)}`);
  clone(checkout, repo.url, repo.commit);
  for (const dep of repo.deps ?? []) {
    clone(join(deps, dep.dir), dep.url, dep.commit);
  }
  console.log(`${repo.dir}: running ${script}`);
  execFileSync("bash", ["-euo", "pipefail", script], {
    cwd: checkout,
    stdio: "inherit",
    env: { ...process.env, ROOT: realworldRoot, DEPS: deps }
  });
  writeFileSync(marker, `${JSON.stringify({ commit: repo.commit, stamp }, null, 2)}\n`);
}

function clone(directory: string, url: string, commit: string): void {
  const git = (...gitArgs: string[]) =>
    execFileSync("git", ["-C", directory, ...gitArgs], { stdio: ["ignore", "ignore", "inherit"] });
  if (!existsSync(join(directory, ".git"))) {
    mkdirSync(directory, { recursive: true });
    git("init", "-q");
    git("remote", "add", "origin", url);
  }
  git("fetch", "-q", "--depth", "1", "origin", commit);
  // --force resets tracked files, so a setup script's patches apply to a clean tree.
  git("checkout", "-q", "--force", "FETCH_HEAD");
}

function headOf(directory: string): string | undefined {
  try {
    return execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return undefined;
  }
}
