// Turns the reports compare.ts wrote into the tables of native-dom's README
// ("Benchmarks"), with each entry's A/A difference beside them.
//
//   compare-summary <results dir> [native-dom commit] [--json=<path>]
//
// Suites, per side and environment, over the timed rounds (round 0 is the warmup):
// wall = median of the timed runs' wallMs; peak PSS = median of their peakPssMB; own cost
// = median environmentMs of the timed runs (Jest: median environmentCpuMs of the profiled
// runs) + median domCpuMs of the profiled runs. Browser-mode projects: median wall and
// peak PSS of the whole-project runs per side, and the tests that passed. A ratio is
// happy-dom's, jsdom's or Chromium's number over native-dom's, so above 1 means native-dom
// costs less or runs faster. The A/A column is how far the second install of the same
// build was from the first, in percent: read gaps of that size as ties.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface SuiteRun {
  dom: string;
  wallMs: number;
  exitCode: number | null;
  peakPssMB?: number;
  environmentMs?: number;
  tests?: { passed: number; total: number };
}

interface OwnCostRun {
  dom: string;
  domCpuMs: number;
  environmentCpuMs?: number;
}

interface BrowserRun {
  mode: string;
  wallMs: number;
  exitCode: number | null;
  peakPssMB?: number;
  tests?: { passed: number; total: number };
}

export interface Measure {
  wallMs?: number;
  peakPssMB?: number;
  ownCostMs?: number;
  passed?: number;
  failedRuns: number;
  rounds: number;
}

export interface EntrySummary {
  kind: "suite" | "browser";
  name: string;
  /** side -> environment (suites) or mode (browser) -> measure */
  sides: Record<string, Record<string, Measure>>;
  binding?: { commit?: string; md5?: string };
}

export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const fileName = /^(suite|browser)-(.+)-(main|aa|chromium|realm)-(\d+)\.json$/;

export function summarize(dir: string): EntrySummary[] {
  type Acc = {
    wall: number[];
    pss: number[];
    env: number[];
    envCpu: number[];
    domCpu: number[];
    passed: number[];
    failed: number;
    rounds: Set<number>;
  };
  const entries = new Map<string, { summary: EntrySummary; acc: Map<string, Acc> }>();
  for (const file of readdirSync(dir).sort()) {
    const match = fileName.exec(file);
    if (!match) continue;
    const [, kind, name, side, roundText] = match;
    const round = Number(roundText);
    if (round === 0) continue;
    let report: {
      results?: SuiteRun[];
      ownCost?: { runs?: OwnCostRun[] };
      runs?: BrowserRun[];
      nativeBinding?: { commit?: string; md5?: string };
    };
    try {
      report = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch {
      continue;
    }
    const key = `${kind}-${name}`;
    const entry = entries.get(key) ?? {
      summary: { kind: kind as "suite" | "browser", name: name!, sides: {} } as EntrySummary,
      acc: new Map<string, Acc>()
    };
    entries.set(key, entry);
    if (report.nativeBinding && side === "main")
      entry.summary.binding = {
        commit: report.nativeBinding.commit,
        md5: report.nativeBinding.md5
      };
    const accFor = (environment: string) => {
      const id = `${side}\0${environment}`;
      const existing = entry.acc.get(id);
      if (existing) return existing;
      const fresh: Acc = {
        wall: [],
        pss: [],
        env: [],
        envCpu: [],
        domCpu: [],
        passed: [],
        failed: 0,
        rounds: new Set()
      };
      entry.acc.set(id, fresh);
      return fresh;
    };
    for (const run of report.results ?? report.runs ?? []) {
      const environment = "dom" in run ? run.dom : run.mode;
      const acc = accFor(environment);
      acc.rounds.add(round);
      if (run.exitCode !== 0) acc.failed++;
      acc.wall.push(run.wallMs);
      if (run.peakPssMB != null) acc.pss.push(run.peakPssMB);
      if ("environmentMs" in run && run.environmentMs) acc.env.push(run.environmentMs);
      if (run.tests) acc.passed.push(run.tests.passed);
    }
    for (const run of report.ownCost?.runs ?? []) {
      const acc = accFor(run.dom);
      acc.domCpu.push(run.domCpuMs);
      if (run.environmentCpuMs) acc.envCpu.push(run.environmentCpuMs);
    }
  }
  return [...entries.values()].map(({ summary, acc }) => {
    for (const [id, a] of acc) {
      const [side, environment] = id.split("\0") as [string, string];
      const env = median(a.env) ?? median(a.envCpu);
      const domCpu = median(a.domCpu);
      (summary.sides[side] ??= {})[environment] = {
        wallMs: median(a.wall),
        peakPssMB: median(a.pss),
        ownCostMs: env !== undefined && domCpu !== undefined ? env + domCpu : undefined,
        passed: median(a.passed),
        failedRuns: a.failed,
        rounds: a.rounds.size
      };
    }
    return summary;
  });
}

const seconds = (ms: number | undefined) =>
  ms === undefined ? "–" : `${(ms / 1000).toFixed(1)} s`;
const ratio = (other: number | undefined, native: number | undefined) =>
  other === undefined || native === undefined || native === 0
    ? "–"
    : `${(other / native).toFixed(2)}x`;
const mb = (value: number | undefined) => (value === undefined ? "–" : value.toFixed(0));
const percent = (aa: number | undefined, main: number | undefined) =>
  aa === undefined || main === undefined || main === 0
    ? "–"
    : `${(((aa - main) / main) * 100).toFixed(1)}%`;

export function markdown(entries: EntrySummary[], commit?: string): string {
  const lines: string[] = [];
  const suites = entries
    .filter((entry) => entry.kind === "suite")
    .sort((a, b) => a.name.localeCompare(b.name));
  const projects = entries
    .filter((entry) => entry.kind === "browser")
    .sort((a, b) => a.name.localeCompare(b.name));
  const binding = entries.find((entry) => entry.binding)?.binding;
  lines.push(`## Benchmarks${commit ? ` at \`${commit.slice(0, 7)}\`` : ""}`, "");
  if (binding?.md5) lines.push(`Binding md5 \`${binding.md5}\`.`, "");
  if (suites.length) {
    lines.push(
      "| Suite | Own cost, native-dom | happy-dom ÷ native-dom | jsdom ÷ native-dom | Wall, native-dom | happy-dom ÷ native-dom | jsdom ÷ native-dom | Peak PSS MB, native-dom / happy-dom / jsdom | A/A wall, PSS | Failed runs |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |"
    );
    for (const entry of suites) {
      const main = entry.sides.main ?? {};
      const happy = main["happy-dom"];
      const jsdom = main.jsdom;
      for (const { label, native, control, failures } of nativeRows(entry)) {
        lines.push(
          `| ${label} | ${seconds(native?.ownCostMs)} | ${ratio(happy?.ownCostMs, native?.ownCostMs)} | ${ratio(jsdom?.ownCostMs, native?.ownCostMs)} | ${seconds(native?.wallMs)} | ${ratio(happy?.wallMs, native?.wallMs)} | ${ratio(jsdom?.wallMs, native?.wallMs)} | ${mb(native?.peakPssMB)} / ${mb(happy?.peakPssMB)} / ${mb(jsdom?.peakPssMB)} | ${control} | ${failures} |`
        );
      }
    }
    lines.push("");
  }
  if (projects.length) {
    lines.push(
      "| Project | Passed, native-dom / Chromium | native-dom | Chromium | Speed | Peak PSS MB, native-dom / Chromium | A/A wall, PSS | Failed runs |",
      "| --- | ---: | ---: | ---: | ---: | --- | --- | ---: |"
    );
    for (const entry of projects) {
      const chromium = entry.sides.chromium?.chromium;
      for (const { label, native, control, failures } of nativeRows(entry)) {
        lines.push(
          `| ${label} | ${native?.passed ?? "–"} / ${chromium?.passed ?? "–"} | ${seconds(native?.wallMs)} | ${seconds(chromium?.wallMs)} | ${ratio(chromium?.wallMs, native?.wallMs)} | ${mb(native?.peakPssMB)} / ${mb(chromium?.peakPssMB)} | ${control} | ${failures} |`
        );
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

function* nativeRows(entry: EntrySummary) {
  const native = entry.sides.main?.["native-dom"];
  const aa = entry.sides.aa?.["native-dom"];
  const realm = entry.sides.realm?.["native-dom"];
  const baseline = entry.kind === "browser" ? "threads" : "project pool";
  const comparisonFailures =
    (entry.sides.chromium?.chromium?.failedRuns ?? 0) +
    (entry.sides.main?.["happy-dom"]?.failedRuns ?? 0) +
    (entry.sides.main?.jsdom?.failedRuns ?? 0);
  yield {
    label: realm ? `${entry.name} (${baseline})` : entry.name,
    native,
    control: `${percent(aa?.wallMs, native?.wallMs)}, ${percent(aa?.peakPssMB, native?.peakPssMB)}`,
    failures: comparisonFailures + (native?.failedRuns ?? 0) + (aa?.failedRuns ?? 0)
  };
  if (realm)
    yield {
      label: `${entry.name} (realmPool)`,
      native: realm,
      control: "–",
      failures: comparisonFailures + realm.failedRuns
    };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const json = args.find((arg) => arg.startsWith("--json="))?.slice("--json=".length);
  const [dir, commit] = args.filter((arg) => !arg.startsWith("--"));
  if (!dir) throw new Error("compare-summary: give the results directory");
  const entries = summarize(dir);
  if (json) writeFileSync(json, `${JSON.stringify(entries, null, 2)}\n`);
  console.log(markdown(entries, commit));
}
