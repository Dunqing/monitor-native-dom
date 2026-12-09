// Collects the nightly matrix's results (src/nightly-job.ts) into the run summary and a
// list of alerts: unexpected failures or a missing result, peak memory over a budget
// (scripts/check-realworld-baseline.mjs --memory-only), and paired timing that flagged a
// suite slower. Shards of one suite are merged first (bench:real:merge).
//
//   tsx src/nightly-summary.ts <results dir> [native-dom commit] [--alerts=<file>]
//
// Prints Markdown; exits 1 when there is an alert.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { extractReport, type JobMeta, summarizeJob } from "./ci-summary.js";
import { mergeReports } from "./realworld-merge.js";
import type { PairedSuite } from "./realworld-paired.js";
import { projectRoot } from "./realworld-native-dom.js";

interface Entry {
  kind: string;
  name: string;
  metas: (JobMeta & { shard?: string })[];
  report: unknown;
  error?: string;
}

export function readEntries(directory: string): Entry[] {
  const byName = new Map<string, Entry>();
  const reports = new Map<string, unknown[]>();
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".meta.json"))
    .sort()) {
    const meta = JSON.parse(readFileSync(join(directory, file), "utf8")) as JobMeta & {
      shard?: string;
    };
    const key = `${meta.kind}-${meta.name}`;
    const entry = byName.get(key) ?? {
      kind: meta.kind,
      name: meta.name,
      metas: [],
      report: undefined
    };
    entry.metas.push(meta);
    byName.set(key, entry);
    let report: unknown;
    try {
      report = extractReport(readFileSync(join(directory, `${meta.id}.json`), "utf8"));
    } catch {
      report = undefined;
    }
    reports.set(key, [...(reports.get(key) ?? []), report]);
  }
  for (const [key, entry] of byName) {
    const parts = reports.get(key)!;
    if (entry.metas.some((meta) => meta.shard)) {
      try {
        entry.report = parts.every(Boolean) ? mergeReports(parts as never[]) : undefined;
        if (!entry.report) entry.error = "a shard left no report";
      } catch (error) {
        entry.error = String(error);
      }
    } else {
      entry.report = parts[0];
    }
  }
  return [...byName.values()];
}

/** The guard's failures for a suite's report, run with --memory-only. */
function memoryProblems(entry: Entry, scratch: string): string[] {
  if (entry.kind !== "suite" || !entry.report) return [];
  const file = join(scratch, `${entry.name}.json`);
  writeFileSync(file, JSON.stringify(entry.report));
  const guard = spawnSync(
    process.execPath,
    [
      join(projectRoot, "scripts", "check-realworld-baseline.mjs"),
      `--report=${file}`,
      `--suite=${entry.name}`,
      "--memory-only"
    ],
    { cwd: projectRoot, encoding: "utf8" }
  );
  return guard.status === 0
    ? []
    : guard.stderr
        .split("\n")
        .filter((line) => line.startsWith("- ") && /peak PSS/.test(line))
        .map((line) => line.slice(2));
}

function readPaired(directory: string): PairedSuite[] {
  return readdirSync(directory)
    .filter((name) => name.startsWith("paired-") && name.endsWith(".json"))
    .flatMap(
      (name) =>
        (JSON.parse(readFileSync(join(directory, name), "utf8")) as { summaries: PairedSuite[] })
          .summaries
    );
}

const percent = (ratio: number) =>
  Number.isFinite(ratio) ? `${ratio >= 1 ? "+" : ""}${((ratio - 1) * 100).toFixed(1)}%` : "-";

export function summarize(
  directory: string,
  commit?: string
): { markdown: string; alerts: string[] } {
  const scratch = mkdtempSync(join(tmpdir(), "nightly-"));
  const alerts: string[] = [];
  const lines = [
    `## native-dom nightly ${commit ? `\`${commit}\`` : ""}`.trimEnd(),
    "",
    "| Suite | Kind | Shards | Status | Passed | Failed | Skipped | Total | Peak PSS (MB) |",
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |"
  ];
  for (const entry of readEntries(directory)) {
    const exitCode = Math.max(...entry.metas.map((meta) => meta.exitCode));
    const row = summarizeJob({ ...entry.metas[0]!, exitCode, wallSeconds: 0 }, entry.report);
    const runs =
      (entry.report as { results?: { peakPssMB?: number }[] } | undefined)?.results ?? [];
    const peak = Math.max(...runs.map((run) => run.peakPssMB ?? 0));
    const memory = memoryProblems(entry, scratch);
    if (entry.error) alerts.push(`${entry.name}: ${entry.error}`);
    else if (row.status !== "pass") {
      alerts.push(
        `${entry.name}: ${row.status}${row.failedTests ? `, ${row.failedTests} unexpected failing tests` : ""}`
      );
    }
    alerts.push(...memory);
    const tests = row.tests;
    lines.push(
      `| ${entry.name} | ${entry.kind} | ${entry.metas.length} | ${row.status}${memory.length ? ", over memory budget" : ""} | ${tests?.passed ?? "-"} | ${tests?.failed ?? "-"} | ${tests?.skipped ?? "-"} | ${tests?.total ?? "-"} | ${peak > 0 ? Math.round(peak) : "-"} |`
    );
  }
  const paired = readPaired(directory);
  if (paired.length > 0) {
    lines.push(
      "",
      "### Paired timing, tonight against last night",
      "",
      "| Suite | Rounds | Tonight / last night | Range | A/A | A/A range | Verdict |",
      "| --- | ---: | ---: | --- | ---: | --- | --- |"
    );
    for (const suite of paired) {
      lines.push(
        `| ${suite.suite} | ${suite.rounds} | ${percent(suite.ratio.median)} | ${percent(suite.ratio.min)} to ${percent(suite.ratio.max)} | ${percent(suite.aa.median)} | ${percent(suite.aa.min)} to ${percent(suite.aa.max)} | ${suite.verdict} |`
      );
      if (suite.verdict === "slower" || suite.verdict === "failed") {
        alerts.push(
          `${suite.suite}: paired timing ${suite.verdict} (${percent(suite.ratio.median)}, A/A ${percent(suite.aa.median)})`
        );
      }
    }
  }
  lines.push(
    "",
    alerts.length
      ? `### ${alerts.length} alert(s)\n\n${alerts.map((alert) => `- ${alert}`).join("\n")}`
      : "No alerts."
  );
  return { markdown: `${lines.join("\n")}\n`, alerts };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop()!)) {
  const args = process.argv.slice(2);
  const alertsFile = args.find((arg) => arg.startsWith("--alerts="))?.slice(9);
  const [directory, commit] = args.filter((arg) => !arg.startsWith("--"));
  if (!directory)
    throw new Error("Usage: tsx src/nightly-summary.ts <results dir> [commit] [--alerts=<file>]");
  const { markdown, alerts } = summarize(directory, commit);
  process.stdout.write(markdown);
  if (alertsFile) writeFileSync(alertsFile, JSON.stringify(alerts, null, 2) + "\n");
  if (alerts.length > 0) process.exitCode = 1;
}
