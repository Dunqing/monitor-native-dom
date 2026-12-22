import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { updateHistory } from "./benchmark-history.mjs";

const projectKey = ({ kind, name }) => `${kind}-${name}`;
const rowProject = ({ group, project }) =>
  `${group === "browser" ? "browser" : "suite"}-${project}`;

const samePlan = (previous, run) =>
  previous.nativeCommit === run.nativeCommit &&
  previous.full === run.full &&
  previous.projects.map(projectKey).join() === run.projects.map(projectKey).join();

/** What a project's own job published: its result and links, which the final report lacks. */
const jobResult = ({ status, profiles, cpuBreakdown }) => ({
  status,
  ...(profiles ? { profiles } : {}),
  ...(cpuBreakdown ? { cpuBreakdown } : {})
});

/**
 * "Re-run failed jobs" starts a new attempt that runs only some projects, yet its final report
 * covers them all. Keep the other projects' job results aside, as `earlier`, for that report. A
 * report marked `ranAll` ignores them: there, a missing result means that the job was lost.
 */
function carryAttempt(previous, run) {
  if (!samePlan(previous, run)) return run;
  const before = new Map(previous.projects.map((project) => [projectKey(project), project]));
  return {
    ...run,
    projects: run.projects.map((project) => {
      if (project.status) return project;
      const old = before.get(projectKey(project));
      const earlier = old.status ? jobResult(old) : old.earlier;
      if (!earlier) return project;
      return run.inProgress ? { ...project, earlier } : { ...project, ...earlier };
    })
  };
}

function mergeAttempt(previous, run, ranAll) {
  if (!samePlan(previous, run)) {
    throw new Error("Cannot merge benchmark reports with different plans");
  }
  const before = new Map(previous.projects.map((project) => [projectKey(project), project]));
  if (!run.inProgress) {
    // The aggregate report is authoritative for measurements. Preserve per-job status.
    return {
      ...run,
      projects: run.projects.map((project) => {
        const old = before.get(projectKey(project));
        return { ...project, ...jobResult(old.status || ranAll ? old : (old.earlier ?? old)) };
      })
    };
  }
  const additions = new Set(run.projects.filter(({ status }) => status).map(projectKey));
  if ([...additions].every((key) => before.get(key).status)) return previous;
  return {
    ...run,
    publishedAt: previous.publishedAt,
    updatedAt: run.publishedAt,
    nodeVersions: [
      ...new Set([...(previous.nodeVersions ?? []), ...(run.nodeVersions ?? [])])
    ].sort(),
    projects: run.projects.map((project) =>
      additions.has(projectKey(project)) ? project : before.get(projectKey(project))
    ),
    rows: [...previous.rows.filter((row) => !additions.has(rowProject(row))), ...run.rows]
  };
}

export function updateFeed(feed, { ranAll, ...run }) {
  if (feed.version !== 1 || !Array.isArray(feed.runs))
    throw new Error("Unsupported benchmark feed");
  const previous = feed.runs.find(({ id }) => id === run.id);
  if (previous && previous.attempt > run.attempt) return feed;
  if (previous?.attempt === run.attempt) {
    if (!previous.inProgress) return feed;
    run = mergeAttempt(previous, run, ranAll);
    if (run === previous) return feed;
  } else if (previous && !ranAll) run = carryAttempt(previous, run);
  const sorted = [...feed.runs.filter(({ id }) => id !== run.id), run].sort(
    (a, b) => b.number - a.number
  );
  return {
    version: 1,
    runs: [
      ...sorted.filter(({ full }) => full).slice(0, 14),
      ...sorted.filter(({ full }) => !full).slice(0, 5)
    ],
    ...(feed.experiments ? { experiments: feed.experiments } : {})
  };
}

/**
 * Experiments (a build paired against a base on one runner) are listed apart from the runs, so
 * a branch never reaches main's scorecard or trends. A retry replaces its earlier attempt.
 */
export function updateExperiments(feed, experiment) {
  if (feed.version !== 1 || !Array.isArray(feed.runs))
    throw new Error("Unsupported benchmark feed");
  const experiments = feed.experiments ?? [];
  const previous = experiments.find(({ id }) => id === experiment.id);
  if (previous && previous.attempt > experiment.attempt) return feed;
  return {
    ...feed,
    experiments: [...experiments.filter(({ id }) => id !== experiment.id), experiment]
      .sort((a, b) => b.number - a.number)
      .slice(0, 10)
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, source] = process.argv.slice(2);
  const feed = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { version: 1, runs: [] };
  const run = JSON.parse(readFileSync(source, "utf8"));
  const result = run.kind === "experiment" ? updateExperiments(feed, run) : updateFeed(feed, run);
  if (result !== feed) writeFileSync(path, `${JSON.stringify(result)}\n`);
  // Finished full runs stay in the history after they leave the feed.
  const historyPath = join(dirname(path), "history.jsonl");
  const history = existsSync(historyPath) ? readFileSync(historyPath, "utf8") : "";
  const updated = updateHistory(history, result.runs);
  if (updated !== history) writeFileSync(historyPath, updated);
  // CPU breakdowns are kept only for the runs the feed still lists.
  const breakdowns = join(dirname(path), "cpu-breakdown");
  if (existsSync(breakdowns)) {
    const kept = new Set(result.runs.map(({ id }) => String(id)));
    for (const runId of readdirSync(breakdowns))
      if (!kept.has(runId)) rmSync(join(breakdowns, runId), { recursive: true, force: true });
  }
}
