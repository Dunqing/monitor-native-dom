// Collects the matrix jobs' results into one Markdown table for the run
// summary.
//
//   tsx src/compatibility-summary.ts <results dir> [native-dom commit]
//
// Each job leaves <id>.json, the stdout of bench:real:raw --json or
// bench:browser --json, and <id>.meta.json (see .github/workflows/compatibility.yml).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { TestCounts } from "./realworld-output.js";

export interface JobMeta {
  id: string;
  kind: "suite" | "browser";
  name: string;
  /** The exit code of the run step. */
  exitCode: number;
  /** The wall time of the run step, in seconds. */
  wallSeconds: number;
}

export interface Row {
  id: string;
  kind: string;
  name: string;
  status: "pass" | "fail" | "no result";
  tests?: TestCounts;
  /** Failing test names the run reported. */
  failedTests: number;
  wallSeconds?: number;
  exitCode?: number;
  /**
   * native-dom's retained-realm warnings in a suite's last run, such as "3+"
   * when a worker hit its limit of three; unset for browser projects.
   */
  realmLeaks?: string;
}

/**
 * The JSON report in a run's stdout. bench:browser prints its progress lines
 * before the report, so the report starts at the first line that is "{".
 */
export function extractReport(stdout: string): unknown {
  const start = stdout.startsWith("{\n") ? 0 : stdout.indexOf("\n{\n");
  if (start < 0) {
    return undefined;
  }
  try {
    return JSON.parse(stdout.slice(start));
  } catch {
    return undefined;
  }
}

interface RunLike {
  exitCode: number | null;
  tests?: TestCounts;
  failedTests?: string[];
  dom?: string;
  mode?: string;
  realmLeakWarnings?: number;
  realmLeakCapped?: boolean;
}

export function summarizeJob(meta: JobMeta, report: unknown): Row {
  const runs = (
    ((report as { results?: RunLike[]; runs?: RunLike[] } | undefined)?.results ??
      (report as { runs?: RunLike[] } | undefined)?.runs ??
      []) as RunLike[]
  ).filter((run) => (run.dom ?? run.mode ?? "native-dom") === "native-dom");
  const row: Row = {
    id: meta.id,
    kind: meta.kind,
    name: meta.name,
    status: "no result",
    failedTests: 0,
    wallSeconds: meta.wallSeconds,
    exitCode: meta.exitCode
  };
  const run = runs.at(-1);
  if (!run) {
    return row;
  }
  row.tests = run.tests;
  row.failedTests = run.failedTests?.length ?? run.tests?.failed ?? 0;
  row.status = meta.exitCode === 0 && run.exitCode === 0 ? "pass" : "fail";
  if (meta.kind === "suite")
    row.realmLeaks = `${run.realmLeakWarnings ?? 0}${run.realmLeakCapped ? "+" : ""}`;
  return row;
}

export function readRows(directory: string): Row[] {
  const rows: Row[] = [];
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".meta.json"))
    .sort()) {
    const meta = JSON.parse(readFileSync(join(directory, file), "utf8")) as JobMeta;
    const output = join(directory, `${meta.id}.json`);
    const report = existsSync(output) ? extractReport(readFileSync(output, "utf8")) : undefined;
    rows.push(summarizeJob(meta, report));
  }
  return rows;
}

export function markdown(rows: Row[], commit?: string): string {
  const icon = { pass: "✅", fail: "❌", "no result": "⚠️" } as const;
  const lines = [
    `## native-dom ${commit ? `\`${commit}\`` : ""}`.trimEnd(),
    "",
    `${rows.filter((row) => row.status === "pass").length} of ${rows.length} passed.`,
    "",
    "| Suite | Kind | Status | Exit | Passed | Failed | Skipped | Total | Realm leaks | Wall (s) |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  ];
  for (const row of rows) {
    const tests = row.tests;
    lines.push(
      `| ${row.name} | ${row.kind} | ${icon[row.status]} ${row.status} | ${row.exitCode ?? "-"} | ${tests?.passed ?? "-"} | ${tests?.failed ?? "-"} | ${tests?.skipped ?? "-"} | ${tests?.total ?? "-"} | ${row.realmLeaks ?? "-"} | ${row.wallSeconds ?? "-"} |`
    );
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop()!)) {
  const [directory, commit] = process.argv.slice(2);
  if (!directory) {
    throw new Error("Usage: tsx src/compatibility-summary.ts <results dir> [native-dom commit]");
  }
  const rows = readRows(directory);
  process.stdout.write(markdown(rows, commit));
}
