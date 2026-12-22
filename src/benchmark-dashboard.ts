import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BenchmarkPlan } from "./benchmark.js";
import type { MatrixEntry } from "./ci-matrix.js";
import {
  comparisonGroups,
  comparisons,
  controlNoise,
  recordedFailures,
  type EntrySummary,
  type Measure
} from "./benchmark-summary.js";
import { projectRoot } from "./realworld-native-dom.js";

export { controlNoise };

interface RunMetadata {
  id: number;
  number: number;
  attempt: number;
  publishedAt: string;
  full: boolean;
  nativeCommit: string;
  /** Every project ran in this attempt, so none keeps an earlier attempt's result. */
  ranAll?: boolean;
}

// Whitelist public, read-only measurements. Never put checkout paths, test output, workload
// fingerprints or native build metadata in the dashboard feed. The one exception to "no test
// output" is publicFailures: the names of the tests that failed in runs that still counted,
// from the suites' public repositories, so the page can list them to look into. domVersion is a public package
// version (happy-dom, jsdom, Chromium); native-dom's is left out while it is unreleased.
function measurements(side: Measure | undefined, reference = false) {
  if (!side) return;
  const { wallMs, wallRangeMs, peakPssMB, ownCostMs, passed, rounds } = side;
  const domVersion =
    reference && typeof side.domVersion === "string" && /^[\w.+-]{1,40}$/.test(side.domVersion)
      ? side.domVersion
      : undefined;
  return {
    wallMs,
    wallRangeMs,
    peakPssMB,
    ownCostMs,
    passed,
    rounds,
    ...(domVersion ? { domVersion } : {})
  };
}

/**
 * The Actions download holding a project's CPU profiles. Only a download of this repository's
 * own run is accepted: the feed is public and the dashboard turns this into a link.
 */
export function profilesUrl(value: string | undefined, runId: number) {
  const match =
    /^https:\/\/github\.com\/Dunqing\/monitor-native-dom\/actions\/runs\/(\d+)\/artifacts\/\d+$/.exec(
      value ?? ""
    );
  return match && Number(match[1]) === runId ? value : undefined;
}

/**
 * Where the publish job stores a project's CPU breakdown on the data branch, beside
 * results.json. The dashboard fetches it from there, so only a plain file name in the run's
 * folder.
 */
export function cpuBreakdownPath(entryId: string, runId: number) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entryId) && !entryId.includes("..")
    ? `cpu-breakdown/${runId}/${entryId}.json`
    : undefined;
}

const maxFailures = 50;
const maxFailureLength = 300;

/**
 * An entry's recorded failures for the public feed: plain one-line names, cut at 300
 * characters, at most 50 per project, most frequent first.
 */
export function publicFailures(entry: EntrySummary | undefined) {
  if (!entry) return [];
  return recordedFailures(entry)
    .map(({ side, test, runs, of }) => {
      const plain = test.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
      return {
        side,
        test: plain.length > maxFailureLength ? `${plain.slice(0, maxFailureLength - 1)}…` : plain,
        runs,
        of
      };
    })
    .filter(({ test, runs, of }) => test && Number.isSafeInteger(runs) && Number.isSafeInteger(of))
    .sort((a, b) => b.runs / b.of - a.runs / a.of || a.test.localeCompare(b.test))
    .slice(0, maxFailures);
}

type DashboardEntry = Pick<MatrixEntry, "kind" | "name" | "id"> & { setupKey?: string };
const projectStatuses = ["success", "failure", "cancelled", "skipped"] as const;
type ProjectStatus = (typeof projectStatuses)[number];

// What `plan.environment` hashes besides the machine: the harness's own versions and code.
let harness: string | undefined;
const harnessKey = () =>
  (harness ??= createHash("sha256")
    .update(readFileSync(join(projectRoot, "pnpm-lock.yaml")))
    .update(readFileSync(join(projectRoot, "src", "benchmark.ts")))
    .digest("hex"));

/**
 * A plan without the machine it ran on (CPU, memory, runner image), but with everything else that
 * sets a measurement up. Undefined when the plan doesn't name its Node release or its machine.
 */
function setupWithoutMachine(plan: BenchmarkPlan) {
  const {
    environment: _environment,
    partEnvironments: _partEnvironments,
    machine,
    partMachines,
    nodeVersion,
    partNodeVersions,
    ...rest
  } = plan;
  const machines = partMachines ?? (machine ? [machine] : []);
  const nodes = partNodeVersions ?? (nodeVersion ? [nodeVersion] : []);
  if (!machines.length || !nodes.length) return;
  return {
    ...rest,
    sides: plan.sides.map(({ side, dom }) => ({ side, dom })),
    nodes: [...new Set(nodes)].sort(),
    cores: [...new Set(machines.map(({ cores }) => cores))].sort((a, b) => a - b),
    harness: harnessKey()
  };
}

export function dashboardRun(
  entries: EntrySummary[],
  matrix: DashboardEntry[],
  metadata: RunMetadata,
  progress?: { id: string; status: ProjectStatus; profiles?: string; cpuBreakdown?: string }
) {
  if (progress && !matrix.some(({ id }) => progress.id === id)) {
    throw new Error(`Project ${progress.id} is not in the benchmark plan`);
  }
  const byProject = new Map(
    entries.flatMap((entry) => {
      const id = `${entry.kind}-${entry.name}`;
      return !progress || progress.id === id ? [[id, entry] as const] : [];
    })
  );
  const planned = matrix.flatMap(({ id }) => {
    const entry = byProject.get(id);
    return entry ? [entry] : [];
  });
  const setupKeys = new Map(matrix.map(({ id, setupKey }) => [id, setupKey]));
  const rows = comparisonGroups.flatMap(([group]) =>
    Array.from(comparisons(planned, group, metadata.nativeCommit), (comparison) => {
      const {
        entry,
        pool,
        ref,
        native,
        other,
        control,
        reasons,
        invalidProfile,
        baseline,
        endToEnd,
        noise,
        indicative,
        tie
      } = comparison;
      const plan = entry.plan;
      const setup = setupKeys.get(`${entry.kind}-${entry.name}`);
      const keyOf = (planned: object) =>
        createHash("sha256")
          .update(
            JSON.stringify([
              entry.kind,
              entry.name,
              setup,
              planned,
              group,
              pool,
              ref,
              native?.checkout,
              native?.workload,
              other?.workload
            ])
          )
          .digest("hex");
      const portable = plan && setupWithoutMachine(plan);
      const history =
        !reasons.length &&
        control &&
        setup &&
        plan?.environment &&
        native?.checkout &&
        native.workload &&
        other?.workload
          ? {
              // Raw times compare only on the same kind of machine; ratios also across machines.
              key: keyOf({
                ...plan,
                sides: plan.sides.map(({ side, dom }) => ({ side, dom }))
              }),
              ...(portable ? { ratioKey: keyOf(portable).slice(0, 16) } : {}),
              wallMs: controlNoise(native.timedSamples?.wall, control.timedSamples?.wall),
              peakPssMB: controlNoise(native.timedSamples?.memory, control.timedSamples?.memory)
            }
          : undefined;
      return {
        group,
        project: entry.name,
        pool,
        reference: ref,
        rounds: entry.plan?.rounds,
        // Measured in this many parts, one job each: times are the parts' sum.
        ...(plan?.shards && plan.shards > 1 ? { parts: plan.shards } : {}),
        // The machine it ran on, or each part's when the parts landed on different machines.
        ...(plan?.machine ? { machine: plan.machine } : {}),
        ...(plan?.partMachines ? { partMachines: plan.partMachines } : {}),
        // What the reference ran on; endToEnd rows include realmPool's own speedup.
        baseline,
        endToEnd,
        native: measurements(native),
        other: measurements(other, true),
        // The job's A/A spread as a |log ratio| half-width; a ratio inside it is a tie.
        noise,
        indicative,
        tie,
        excluded: entry.excluded,
        history,
        reasons,
        invalidProfile
      };
    })
  );
  return {
    ...metadata,
    inProgress: Boolean(progress),
    nodeVersions: [
      ...new Set(planned.flatMap(({ plan }) => plan?.partNodeVersions ?? plan?.nodeVersion ?? []))
    ].sort(),
    projects: matrix.map(({ id, name, kind }) => {
      const entry = byProject.get(id);
      const reported = entry
        ? Object.values(entry.sides).some((group) =>
            Object.values(group).some((side) => side.rounds > 0)
          )
        : false;
      const failures = publicFailures(entry);
      return {
        name,
        kind,
        reported,
        ...(failures.length ? { failures } : {}),
        ...(progress && progress.id === id
          ? {
              status: progress.status,
              ...(progress.profiles ? { profiles: progress.profiles } : {}),
              ...(progress.cpuBreakdown ? { cpuBreakdown: progress.cpuBreakdown } : {})
            }
          : {})
      };
    }),
    rows
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [summary, matrix, output] = process.argv.slice(2);
  const {
    GITHUB_RUN_ID,
    GITHUB_RUN_NUMBER,
    GITHUB_RUN_ATTEMPT,
    NATIVE_COMMIT,
    FULL_MATRIX,
    ENTRY_ID,
    ENTRY_STATUS,
    PROFILES_URL,
    CPU_BREAKDOWN_FILE,
    PLAN_ATTEMPT
  } = process.env;
  if (!NATIVE_COMMIT || !/^[0-9a-f]{40}$/.test(NATIVE_COMMIT)) {
    throw new Error("benchmark-dashboard: missing or invalid native-dom SHA");
  }
  const metadata = {
    id: Number(GITHUB_RUN_ID),
    number: Number(GITHUB_RUN_NUMBER),
    attempt: Number(GITHUB_RUN_ATTEMPT),
    publishedAt: new Date().toISOString(),
    full: FULL_MATRIX === "true",
    nativeCommit: NATIVE_COMMIT,
    // "Re-run failed jobs" keeps the plan job of an earlier attempt; "Re-run all jobs" does not.
    ...(PLAN_ATTEMPT && PLAN_ATTEMPT === GITHUB_RUN_ATTEMPT ? { ranAll: true } : {})
  };
  if (
    ![metadata.id, metadata.number, metadata.attempt].every(
      (value) => Number.isSafeInteger(value) && value > 0
    )
  ) {
    throw new Error("benchmark-dashboard: missing or invalid GitHub run metadata");
  }
  let progress;
  if (ENTRY_ID || ENTRY_STATUS) {
    const status = projectStatuses.find((value) => value === ENTRY_STATUS);
    if (!ENTRY_ID || !status) throw new Error("benchmark-dashboard: invalid project status");
    progress = {
      id: ENTRY_ID,
      status,
      profiles: profilesUrl(PROFILES_URL, metadata.id),
      // Set when the publish job prepared the project's CPU breakdown file.
      cpuBreakdown:
        CPU_BREAKDOWN_FILE && existsSync(CPU_BREAKDOWN_FILE)
          ? cpuBreakdownPath(ENTRY_ID, metadata.id)
          : undefined
    };
  }
  const run = dashboardRun(
    JSON.parse(readFileSync(summary, "utf8")),
    JSON.parse(matrix),
    metadata,
    progress
  );
  writeFileSync(output, `${JSON.stringify(run)}\n`);
}
