// Runs one job of the nightly matrix (src/nightly-plan.ts): each entry once on tonight's
// build through scripts/run-entry.sh, then, when last night's build is given, paired
// timing of the job's fast suites (bench:real:paired).
//
//   JOB='<matrix entry as JSON>' tsx src/nightly-job.ts <results dir> [--base-tarballs=<dir>]
//
// Expects the job's checkouts set up and tonight's build installed (bench:real:install).
// Exits 1 when an entry failed; a paired-timing verdict is left to the summary.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { nativeDomInstallRoot, projectRoot, realworldRoot } from "./realworld-native-dom.js";
import type { NightlyJob } from "./nightly-plan.js";

const job = JSON.parse(process.env.JOB ?? "null") as NightlyJob | null;
const [results, ...rest] = process.argv.slice(2);
if (!job || !results) {
  throw new Error(
    "Usage: JOB='<matrix entry>' tsx src/nightly-job.ts <results dir> [--base-tarballs=<dir>]"
  );
}
const baseTarballs = rest.find((arg) => arg.startsWith("--base-tarballs="))?.slice(16);
const resultsDir = resolve(results);
mkdirSync(resultsDir, { recursive: true });

let failed = false;
for (const entry of job.entries) {
  console.log(`\n== ${entry.kind} ${entry.name}${entry.shard ? ` shard ${entry.shard}` : ""}`);
  const run = spawnSync(
    "bash",
    [
      join(projectRoot, "scripts", "run-entry.sh"),
      entry.kind,
      entry.name,
      resultsDir,
      ...(entry.shard ? [entry.shard] : [])
    ],
    { cwd: projectRoot, stdio: "inherit" }
  );
  if (run.status !== 0) failed = true;
}

if (job.paired && baseTarballs && existsSync(baseTarballs)) {
  const baseInstall = join(realworldRoot, ".native-dom-install-base");
  console.log(`\n== paired timing: ${job.paired}`);
  const install = spawnSync(
    "pnpm",
    ["-s", "bench:real:install", `--tarballs=${resolve(baseTarballs)}`],
    {
      cwd: projectRoot,
      stdio: "inherit",
      env: { ...process.env, NATIVE_DOM_REALWORLD_INSTALL: baseInstall }
    }
  );
  if (install.status === 0) {
    spawnSync(
      "pnpm",
      [
        "-s",
        "bench:real:paired",
        `--suite=${job.paired}`,
        `--base=${baseInstall}`,
        `--head=${nativeDomInstallRoot}`,
        `--rounds=${job.pairedRounds}`,
        `--json=${join(resultsDir, `paired-${job.id}.json`)}`
      ],
      { cwd: projectRoot, stdio: "inherit" }
    );
  } else {
    console.error("installing last night's build failed; no paired timing");
  }
} else if (job.paired) {
  console.log("\nno build from last night (or the same commit); no paired timing");
}
process.exitCode = failed ? 1 : 0;
