import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { MatrixEntry } from "./ci-matrix.js";
import type { PairedSuite, PairedVerdict } from "./realworld-paired.js";

/**
 * An experiment: a native-dom build (usually a branch) paired against a base build (usually
 * main) on the same runner, round by round. The dashboard lists experiments apart from the
 * daily runs, so a branch never mixes into main's scorecard or trends.
 */
export interface Experiment {
  kind: "experiment";
  id: number;
  number: number;
  attempt: number;
  publishedAt: string;
  head: { ref: string; commit: string };
  base: { ref: string; commit: string };
  /** The smallest change, in percent, that counts as faster or slower. */
  threshold?: number;
  projects: { name: string; reported: boolean }[];
  rows: ExperimentRow[];
}

export interface ExperimentRow {
  project: string;
  pool: "project" | "realm";
  rounds: number;
  wall: ExperimentVerdict & { baseMs: number; headMs: number };
  memory: ExperimentVerdict & { baseMB?: number; headMB?: number };
}

type ExperimentVerdict = Pick<PairedVerdict, "ratio" | "aa" | "verdict">;

// Branch and tag names are public on the page: keep to the characters git refs normally use.
const refName = (value: string | undefined) =>
  value && /^[\w.+/-]{1,100}$/.test(value) && !value.includes("..") ? value : undefined;
const sha = (value: string | undefined) =>
  value && /^[0-9a-f]{40}$/.test(value) ? value : undefined;
const finite = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const range = (value: PairedVerdict["ratio"] | undefined) => ({
  median: finite(value?.median) ?? NaN,
  min: finite(value?.min) ?? NaN,
  max: finite(value?.max) ?? NaN
});
const verdicts = new Set(["slower", "faster", "within noise", "failed"]);

// Whitelist the measurements: the paired report also holds install paths and test fingerprints.
function row(summary: PairedSuite): ExperimentRow | undefined {
  if (typeof summary.suite !== "string" || !verdicts.has(summary.verdict)) return;
  const memory = summary.memory;
  return {
    project: summary.suite,
    pool: summary.pool === "realm" ? "realm" : "project",
    rounds: finite(summary.rounds) ?? 0,
    wall: {
      ratio: range(summary.ratio),
      aa: range(summary.aa),
      verdict: summary.verdict,
      baseMs: finite(summary.medianMs?.base) ?? NaN,
      headMs: finite(summary.medianMs?.head) ?? NaN
    },
    memory: {
      ratio: range(memory?.ratio),
      aa: range(memory?.aa),
      verdict: memory && verdicts.has(memory.verdict) ? memory.verdict : "failed",
      ...(finite(memory?.medianMB?.base) ? { baseMB: memory!.medianMB.base } : {}),
      ...(finite(memory?.medianMB?.head) ? { headMB: memory!.medianMB.head } : {})
    }
  };
}

export function experiment(
  reports: { summaries?: PairedSuite[]; threshold?: number }[],
  matrix: Pick<MatrixEntry, "name" | "kind">[],
  metadata: Omit<Experiment, "kind" | "projects" | "rows" | "threshold">
): Experiment {
  const rows = reports
    .flatMap((report) => report.summaries ?? [])
    .map(row)
    .filter((value): value is ExperimentRow => value !== undefined);
  const threshold = reports.map((report) => finite(report.threshold)).find(Boolean);
  return {
    kind: "experiment",
    ...metadata,
    ...(threshold ? { threshold } : {}),
    projects: matrix
      .filter(({ kind }) => kind === "suite")
      .map(({ name }) => ({ name, reported: rows.some((row) => row.project === name) })),
    rows
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, matrix, output] = process.argv.slice(2);
  const env = process.env;
  const head = { ref: refName(env.HEAD_REF), commit: sha(env.HEAD_SHA) };
  const base = { ref: refName(env.BASE_REF), commit: sha(env.BASE_SHA) };
  const metadata = {
    id: Number(env.GITHUB_RUN_ID),
    number: Number(env.GITHUB_RUN_NUMBER),
    attempt: Number(env.GITHUB_RUN_ATTEMPT),
    publishedAt: new Date().toISOString()
  };
  if (!head.ref || !head.commit || !base.ref || !base.commit)
    throw new Error("benchmark-experiment: missing or invalid native-dom refs");
  if (
    ![metadata.id, metadata.number, metadata.attempt].every(
      (value) => Number.isSafeInteger(value) && value > 0
    )
  )
    throw new Error("benchmark-experiment: missing or invalid GitHub run metadata");
  const reports = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")))
    : [];
  const result = experiment(reports, JSON.parse(matrix), {
    ...metadata,
    head: { ref: head.ref, commit: head.commit },
    base: { ref: base.ref, commit: base.commit }
  });
  writeFileSync(output, `${JSON.stringify(result)}\n`);
}
