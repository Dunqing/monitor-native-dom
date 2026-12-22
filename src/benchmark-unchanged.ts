import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The parts of a published run in the results feed that say what it measured. */
interface PublishedRun {
  id: number;
  number: number;
  full: boolean;
  inProgress?: boolean;
  nativeCommit: string;
  nodeVersions?: string[];
  projects: { name: string; reported: boolean; status?: string }[];
}

/** Files that can change without changing a measurement. Any other file counts. */
const unmeasured = [
  /^dashboard\//,
  /^docs\//,
  /\.md$/,
  /\.test\.ts$/,
  /^scripts\/build-dashboard\.ts$/,
  /^scripts\/benchmark-(alert|history)\.mjs$/,
  /^void\.config\.ts$/,
  // Paired runs, which are never scheduled.
  /^src\/(realworld-paired|benchmark-experiment)\.ts$/,
  /^src\/compatibility(-summary)?\.ts$/,
  /^scripts\/compatibility-entry\.sh$/,
  /^\.github\/workflows\/compatibility\.yml$/
];

/** The newest full run in the feed, which a scheduled run would repeat. */
export const lastFullRun = (runs: PublishedRun[]) =>
  runs.filter((run) => run.full).sort((a, b) => b.number - a.number)[0];

/**
 * Why a scheduled run has something new to measure since `last`, or undefined when it would only
 * repeat it. `changedFiles` are this repository's files that changed since that run, undefined
 * when they are not known.
 */
export function reasonToRun(
  last: PublishedRun | undefined,
  now: { nativeCommit: string; nodeVersion: string; changedFiles?: string[] }
): string | undefined {
  if (!last) return "there is no full run yet";
  if (last.nativeCommit !== now.nativeCommit) return "native-dom has a new commit";
  if (last.inProgress) return `run #${last.number} did not finish`;
  const lost = last.projects.filter(({ reported, status }) => !reported || status !== "success");
  if (lost.length || !last.projects.length)
    return `run #${last.number} has failed or missing projects`;
  if (!last.nodeVersions?.includes(now.nodeVersion)) return `Node is now ${now.nodeVersion}`;
  if (!now.changedFiles) return `the changes since run #${last.number} are unknown`;
  const measured = now.changedFiles.find((file) => !unmeasured.some((path) => path.test(file)));
  return measured && `${measured} changed`;
}

// `last <feed>` prints the last full run's id. `check <feed> <native commit> <changed files>`
// prints why to run, or nothing when nothing changed; the last argument names a file with one
// path a line, or is empty when the changes are unknown.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, feed, nativeCommit = "", changes] = process.argv.slice(2);
  const last = lastFullRun(JSON.parse(readFileSync(feed!, "utf8")).runs);
  if (command === "last") console.log(last?.id ?? "");
  else {
    const changedFiles = changes
      ? readFileSync(changes, "utf8").split("\n").filter(Boolean)
      : undefined;
    console.log(
      reasonToRun(last, { nativeCommit, nodeVersion: process.version, changedFiles }) ?? ""
    );
  }
}
