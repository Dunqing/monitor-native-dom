import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { MatrixEntry } from "./ci-matrix.js";
import {
  comparisonGroups,
  comparisons,
  type EntrySummary,
  type Measure
} from "./benchmark-summary.js";

interface RunMetadata {
  id: number;
  number: number;
  attempt: number;
  publishedAt: string;
  full: boolean;
  nativeCommit: string;
}

// Whitelist public, read-only measurements. Never put checkout paths, test output, workload
// fingerprints or native build metadata in the dashboard feed.
function measurements(side: Measure | undefined) {
  if (!side) return;
  const { wallMs, wallRangeMs, peakPssMB, ownCostMs, passed } = side;
  return { wallMs, wallRangeMs, peakPssMB, ownCostMs, passed };
}

export function controlNoise(main?: number[], control?: number[]) {
  const positive = (value: number) => Number.isFinite(value) && value > 0;
  if (
    !main ||
    !control ||
    main.length < 2 ||
    main.length !== control.length ||
    !main.every(positive) ||
    !control.every(positive)
  )
    return;
  return Math.max(...main.map((value, i) => Math.abs(Math.log(control[i] / value))));
}

type DashboardEntry = Pick<MatrixEntry, "kind" | "name" | "id"> & { setupKey?: string };

export function dashboardRun(
  entries: EntrySummary[],
  matrix: DashboardEntry[],
  metadata: RunMetadata
) {
  const byProject = new Map(entries.map((entry) => [`${entry.kind}-${entry.name}`, entry]));
  const planned = matrix.flatMap(({ id }) => {
    const entry = byProject.get(id);
    return entry ? [entry] : [];
  });
  const setupKeys = new Map(matrix.map(({ id, setupKey }) => [id, setupKey]));
  const rows = comparisonGroups.flatMap(([group]) =>
    Array.from(comparisons(planned, group, metadata.nativeCommit), (comparison) => {
      const { entry, pool, ref, native, other, control, reasons, invalidProfile } = comparison;
      const plan = entry.plan;
      const setup = setupKeys.get(`${entry.kind}-${entry.name}`);
      const history =
        !reasons.length &&
        control &&
        setup &&
        plan?.environment &&
        native?.checkout &&
        native.workload &&
        other?.workload
          ? {
              key: createHash("sha256")
                .update(
                  JSON.stringify([
                    entry.kind,
                    entry.name,
                    setup,
                    plan,
                    group,
                    pool,
                    ref,
                    native.checkout,
                    native.workload,
                    other.workload
                  ])
                )
                .digest("hex"),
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
        native: measurements(native),
        other: measurements(other),
        history,
        reasons,
        invalidProfile
      };
    })
  );
  return {
    ...metadata,
    nodeVersions: [...new Set(planned.flatMap(({ plan }) => plan?.nodeVersion ?? []))].sort(),
    projects: matrix.map(({ id, name, kind }) => {
      const entry = byProject.get(id);
      const reported = entry
        ? Object.values(entry.sides).some((group) =>
            Object.values(group).some((side) => side.rounds > 0)
          )
        : false;
      return { name, kind, reported };
    }),
    rows
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [summary, matrix, output] = process.argv.slice(2);
  const { GITHUB_RUN_ID, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, NATIVE_COMMIT, FULL_MATRIX } =
    process.env;
  if (!NATIVE_COMMIT || !/^[0-9a-f]{40}$/.test(NATIVE_COMMIT)) {
    throw new Error("benchmark-dashboard: missing or invalid native-dom SHA");
  }
  const metadata = {
    id: Number(GITHUB_RUN_ID),
    number: Number(GITHUB_RUN_NUMBER),
    attempt: Number(GITHUB_RUN_ATTEMPT),
    publishedAt: new Date().toISOString(),
    full: FULL_MATRIX === "true",
    nativeCommit: NATIVE_COMMIT
  };
  if (
    ![metadata.id, metadata.number, metadata.attempt].every(
      (value) => Number.isSafeInteger(value) && value > 0
    )
  ) {
    throw new Error("benchmark-dashboard: missing or invalid GitHub run metadata");
  }
  const run = dashboardRun(JSON.parse(readFileSync(summary, "utf8")), JSON.parse(matrix), metadata);
  writeFileSync(output, `${JSON.stringify(run)}\n`);
}
