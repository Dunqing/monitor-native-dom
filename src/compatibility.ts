// Runs what the Compatibility workflow runs, on this machine: builds native-dom, packs
// and installs it, then sets up and runs the selected suites and browser-mode
// projects once each on native-dom, one at a time, and writes their JSON
// reports and a pass-count summary.
//
//   pnpm compatibility [--native-dom=<checkout> | --ref=<native-dom ref>]
//                [--suites=all|<name>,...] [--results=<dir>] [--no-build] [--resume]
//
// --native-dom builds that checkout in place (--no-build uses it as built);
// --ref (default main) fetches the commit into $NATIVE_DOM_REALWORLD_ROOT/native-dom
// and builds it there. Packed builds of a clean commit are kept in
// $NATIVE_DOM_REALWORLD_ROOT/.packed/<commit> and reused. Suite names are those
// of the workflow's suites input (see src/ci-matrix.ts). Results go to
// tmp/monitor/<commit> by default; --resume keeps the entries already there
// and runs only the others. Exits non-zero when a run failed.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { matrix } from "./ci-matrix.js";
import { markdown, readRows } from "./compatibility-summary.js";
import { checkoutCommit, projectRoot, realworldRoot } from "./realworld-native-dom.js";

const nativeDomUrl = "https://github.com/Dunqing/native-dom";

interface Options {
  nativeDom?: string;
  ref: string;
  suites: string;
  results?: string;
  build: boolean;
  resume: boolean;
}

const options = parseArguments(process.argv.slice(2));
const entries = matrix(options.suites);
const checkout = options.nativeDom ?? fetchRef(options.ref);
const { commit, dirty } = checkoutCommit(checkout);
if (!commit) {
  throw new Error(`${checkout} is not a git checkout`);
}
const label = `${commit.slice(0, 10)}${dirty ? "-dirty" : ""}`;
console.log(`native-dom ${commit}${dirty ? " (dirty)" : ""} in ${checkout}`);

// Build and pack, or reuse the packed build of a clean commit.
const packed = join(realworldRoot, ".packed", label);
if (dirty || !existsSync(join(packed, "native-dom-source.json"))) {
  rmSync(packed, { recursive: true, force: true });
  if (options.build) {
    run("bash", [join(projectRoot, "scripts", "build-native-dom.sh"), checkout, packed]);
  } else {
    run("pnpm", ["-s", "bench:real:install", `--native-dom=${checkout}`, `--pack=${packed}`]);
  }
} else {
  console.log(`reusing the packed build in ${packed}`);
}
run("pnpm", ["-s", "bench:real:install", `--tarballs=${packed}`]);

const results = options.results ?? join(projectRoot, "tmp", "monitor", label);
if (!options.resume) {
  rmSync(results, { recursive: true, force: true });
}
mkdirSync(results, { recursive: true });
let failed = 0;
for (const [index, entry] of entries.entries()) {
  if (options.resume && existsSync(join(results, `${entry.id}.meta.json`))) {
    console.log(`[${index + 1}/${entries.length}] ${entry.kind} ${entry.name}: done, skipped`);
    continue;
  }
  console.log(`\n[${index + 1}/${entries.length}] ${entry.kind} ${entry.name}`);
  // A failed setup leaves no report; the summary lists the entry as "no result".
  const setup = spawnSync("pnpm", ["-s", "bench:real:setup", entry.checkout], {
    cwd: projectRoot,
    stdio: "inherit"
  });
  if (setup.status !== 0) {
    failed++;
    writeFileSync(
      join(results, `${entry.id}.meta.json`),
      `${JSON.stringify({ id: entry.id, kind: entry.kind, name: entry.name, exitCode: setup.status ?? 1, wallSeconds: 0, setupFailed: true })}\n`
    );
    continue;
  }
  const status = spawnSync(
    "bash",
    [join(projectRoot, "scripts", "compatibility-entry.sh"), entry.kind, entry.name, results],
    { cwd: projectRoot, stdio: ["ignore", "inherit", "inherit"] }
  ).status;
  if (status !== 0) {
    failed++;
  }
}

const summary = markdown(readRows(results), commit);
writeFileSync(join(results, "summary.md"), summary);
console.log(`\n${summary}`);
console.log(`reports and summary in ${results}`);
process.exitCode = failed > 0 ? 1 : 0;

function fetchRef(ref: string): string {
  const directory = join(realworldRoot, "native-dom");
  const git = (...args: string[]) => run("git", ["-C", directory, ...args]);
  if (!existsSync(join(directory, ".git"))) {
    mkdirSync(directory, { recursive: true });
    git("init", "-q");
    git("remote", "add", "origin", nativeDomUrl);
  }
  git("fetch", "-q", "--depth", "1", "origin", ref);
  git("checkout", "-q", "--force", "FETCH_HEAD");
  git("clean", "-q", "-ffd", "--exclude=node_modules", "--exclude=target");
  return directory;
}

function run(command: string, args: string[]): void {
  execFileSync(command, args, { cwd: projectRoot, stdio: "inherit" });
}

function parseArguments(args: string[]): Options {
  const options: Options = { ref: "main", suites: "all", build: true, resume: false };
  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    if (arg === "--no-build") {
      options.build = false;
      continue;
    }
    if (arg === "--resume") {
      options.resume = true;
      continue;
    }
    const [name, value] = arg.split(/=(.*)/s, 2);
    if (!value) {
      throw new Error(`Unknown or incomplete option ${arg}`);
    }
    if (name === "--native-dom") {
      options.nativeDom = resolve(value);
    } else if (name === "--ref") {
      options.ref = value;
    } else if (name === "--suites") {
      options.suites = value;
    } else if (name === "--results") {
      options.results = resolve(value);
    } else {
      throw new Error(`Unknown option ${arg}`);
    }
  }
  if (options.nativeDom && args.some((arg) => arg.startsWith("--ref="))) {
    throw new Error("--native-dom and --ref exclude each other");
  }
  return options;
}
