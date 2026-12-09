import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = parseArgs(process.argv.slice(2));
const baselinePath = resolve(
  projectRoot,
  options.baseline ?? "benchmarks/realworld-baselines.json"
);

if (!options.report) {
  printUsage();
  process.exit(2);
}

const baseline = readJsonFile(baselinePath);
const report = parseJsonReport(readFileSync(resolve(projectRoot, options.report), "utf8"));
const selectedSuites = options.suites ?? Object.keys(baseline.suites ?? {});
const rows = [];
const failures = [];

// realworld.ts records the native binding it timed. Debug builds are much
// slower, so their reports cannot be held against release baselines.
if (report.nativeBinding?.profile === "debug") {
  failures.push(
    `report timed a debug native-dom binding (${report.nativeBinding.path}); rebuild with \`pnpm --filter @native-dom/native-core build:native\``
  );
} else if (!report.nativeBinding) {
  console.warn("warning: report does not record its native-dom binding; it may predate the check");
}
// Reports include failing runs, for their test counts; a report with one is
// not a timing result.
for (const result of report.results ?? []) {
  if (result.exitCode !== 0) {
    // failedTests names only the unexpected failures; acceptedFailures, in
    // reports that have it, the known failures that ran in place.
    const counts = [
      result.failedTests?.length ? `${result.failedTests.length} unexpected failing tests` : "",
      result.acceptedFailures?.length ? `${result.acceptedFailures.length} accepted` : ""
    ].filter(Boolean);
    failures.push(
      `${result.suite} [${result.dom}] run ${result.index} failed${counts.length ? ` (${counts.join(", ")})` : ""}`
    );
  } else if (result.environmentError) {
    // The tests passed, but not in the environment the run was meant to time.
    failures.push(
      `${result.suite} [${result.dom}] run ${result.index}: ${result.environmentError}`
    );
  }
}

// A sharded run (or shards merged with bench:real:merge) times only part of each suite,
// or sums parallel jobs' times, so only its failures and peak memory are checked.
const sharded = Boolean(report.shard || report.shards);
if (sharded && !options.memoryOnly) {
  failures.push("report is from a --shard run; check it with --memory-only");
}

for (const suite of options.memoryOnly ? [] : selectedSuites) {
  const budget = baseline.suites?.[suite];
  if (!budget) {
    failures.push(`${suite}: missing baseline budget`);
    continue;
  }

  const native = summaryFor(report, suite, "native-dom");
  const happy = summaryFor(report, suite, "happy-dom");
  const jsdom = summaryFor(report, suite, "jsdom");
  if (!native) {
    if (options.allowMissing) {
      rows.push([suite, "missing", "-", "-", "-", "-", "-", "skip"]);
      continue;
    }
    failures.push(`${suite}: missing native-dom summary`);
    continue;
  }

  // A failing DOM's timings are not a result (the failing run is reported
  // above): they count toward no budget or ratio.
  if (native.failing) {
    rows.push([suite, "failing", "-", "-", "-", "-", "-", "fail"]);
    continue;
  }
  const nativeMedian = native.wallMs?.median;
  const happyMedian = happy?.failing ? undefined : happy?.wallMs?.median;
  const jsdomMedian = jsdom?.failing ? undefined : jsdom?.wallMs?.median;
  if (typeof nativeMedian !== "number") {
    failures.push(`${suite}: native-dom summary has no wallMs.median`);
    continue;
  }

  const limit = budget.maxNativeWallMedianMs;
  const ratio =
    typeof happyMedian === "number" && nativeMedian > 0 ? happyMedian / nativeMedian : undefined;
  const jsdomRatio =
    typeof jsdomMedian === "number" && nativeMedian > 0 ? jsdomMedian / nativeMedian : undefined;
  const problems = [];
  if (typeof limit === "number" && nativeMedian > limit) {
    problems.push(`native ${formatMs(nativeMedian)} > budget ${formatMs(limit)}`);
  }
  if (
    typeof budget.minHappyNativeRatio === "number" &&
    typeof ratio === "number" &&
    ratio < budget.minHappyNativeRatio
  ) {
    problems.push(
      `happy/native ${ratio.toFixed(2)}x < budget ${budget.minHappyNativeRatio.toFixed(2)}x`
    );
  }

  if (
    typeof budget.minJsdomNativeRatio === "number" &&
    typeof jsdomRatio === "number" &&
    jsdomRatio < budget.minJsdomNativeRatio
  ) {
    problems.push(
      `jsdom/native ${jsdomRatio.toFixed(2)}x < budget ${budget.minJsdomNativeRatio.toFixed(2)}x`
    );
  }

  if (problems.length > 0) {
    failures.push(`${suite}: ${problems.join("; ")}`);
  }

  rows.push([
    suite,
    formatMs(nativeMedian),
    formatMs(limit),
    happy?.failing ? "failing" : typeof happyMedian === "number" ? formatMs(happyMedian) : "-",
    typeof ratio === "number" ? `${ratio.toFixed(2)}x` : "-",
    jsdom?.failing ? "failing" : typeof jsdomMedian === "number" ? formatMs(jsdomMedian) : "-",
    typeof jsdomRatio === "number" ? `${jsdomRatio.toFixed(2)}x` : "-",
    problems.length === 0 ? "pass" : "fail"
  ]);
}

if (!options.memoryOnly)
  printTable(
    [
      "suite",
      "native median",
      "native budget",
      "happy median",
      "happy/native",
      "jsdom median",
      "jsdom/native",
      "status"
    ],
    rows
  );

printPeakMemory(report, baseline, selectedSuites, failures);
if (!options.memoryOnly) printOwnCost(report, baseline, selectedSuites);

if (failures.length > 0) {
  console.error("\nReal-world performance guard failed:");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log("\nReal-world performance guard passed.");

function parseArgs(args) {
  const parsed = {
    allowMissing: false,
    memoryOnly: false,
    baseline: undefined,
    report: undefined,
    suites: undefined
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
      continue;
    }
    if (arg === "--allow-missing") {
      parsed.allowMissing = true;
      continue;
    }
    if (arg === "--memory-only") {
      parsed.memoryOnly = true;
      continue;
    }
    if (arg === "--baseline") {
      parsed.baseline = readArgValue(args, ++index, arg);
      continue;
    }
    if (arg.startsWith("--baseline=")) {
      parsed.baseline = arg.slice("--baseline=".length);
      continue;
    }
    if (arg === "--report") {
      parsed.report = readArgValue(args, ++index, arg);
      continue;
    }
    if (arg.startsWith("--report=")) {
      parsed.report = arg.slice("--report=".length);
      continue;
    }
    if (arg === "--suite" || arg === "--suites") {
      parsed.suites = readArgValue(args, ++index, arg).split(",").filter(Boolean);
      continue;
    }
    if (arg.startsWith("--suite=")) {
      parsed.suites = arg.slice("--suite=".length).split(",").filter(Boolean);
      continue;
    }
    if (arg.startsWith("--suites=")) {
      parsed.suites = arg.slice("--suites=".length).split(",").filter(Boolean);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return parsed;
}

function readArgValue(args, index, flag) {
  const value = args[index];
  if (!value) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function parseJsonReport(text) {
  try {
    return JSON.parse(text);
  } catch {
    const extracted = extractLastJsonObject(text);
    if (extracted) {
      return JSON.parse(extracted);
    }
    throw new Error("Could not parse report JSON. Pass a file produced by realworld.ts --json.");
  }
}

function extractLastJsonObject(text) {
  const trimmedLength = text.trimEnd().length;
  let fallback = null;
  for (let start = text.lastIndexOf("{"); start >= 0; start = text.lastIndexOf("{", start - 1)) {
    const end = findJsonObjectEnd(text, start);
    if (end === -1) {
      continue;
    }
    const candidate = text.slice(start, end);
    try {
      const parsed = JSON.parse(candidate);
      if (isRealworldReport(parsed)) {
        if (end === trimmedLength) {
          return candidate;
        }
        fallback ??= candidate;
      }
    } catch {
      // Continue scanning earlier opening braces.
    }
  }
  return fallback;
}

function findJsonObjectEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      depth++;
      continue;
    }
    if (char === "}") {
      depth--;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return -1;
}

// A DOM with a failing run is `failing`: reports made before summaries carried
// the flag mark it only on the runs.
function summaryFor(report, suite, dom) {
  const results = Array.isArray(report.results)
    ? report.results.filter((result) => result.suite === suite && result.dom === dom)
    : [];
  const failing = results.some(runFailed);
  const summary = report.summaries?.[`${suite}\u0000${dom}`];
  if (summary) {
    return failing ? { ...summary, failing: true } : summary;
  }
  const wallValues = results
    .map((result) => result.wallMs)
    .filter((value) => typeof value === "number");
  if (wallValues.length === 0) {
    return null;
  }
  return {
    wallMs: summarize(wallValues),
    ...(failing ? { failing: true } : {})
  };
}

function runFailed(result) {
  return result.exitCode !== 0 || Boolean(result.environmentError);
}

function isRealworldReport(value) {
  return Boolean(
    value && typeof value === "object" && (value.summaries || Array.isArray(value.results))
  );
}

function summarize(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1]
  };
}

function percentile(sorted, percentileValue) {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * percentileValue) - 1);
  return sorted[Math.max(0, index)];
}

function printTable(headers, rows) {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => String(row[index] ?? "").length))
  );
  const line = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join("  ");
  console.log(line(headers));
  console.log(line(widths.map((width) => "-".repeat(width))));
  for (const row of rows) {
    console.log(line(row));
  }
}

function formatMs(value) {
  if (typeof value !== "number") {
    return "-";
  }
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
}

function printUsage() {
  console.error(`Usage:
  node scripts/check-realworld-baseline.mjs --report <realworld-json-output>

Options:
  --baseline <path>       Baseline JSON path. Defaults to benchmarks/realworld-baselines.json.
  --suite <a,b>           Restrict to specific suites.
  --allow-missing         Skip suites missing from the report.
  --memory-only           Check failures and peak PSS budgets only, not wall times;
                          required for --shard reports and merged shards.`);
}

// Peak PSS of each run's process tree and of its largest process, which the
// harness samples from /proc. It fails only a suite whose budget sets
// maxNativePeakPssMB, against native-dom's median.
function printPeakMemory(report, baseline, suites, failures) {
  const rows = [];
  for (const suite of suites) {
    for (const dom of ["native-dom", "happy-dom", "jsdom", "turbo-dom"]) {
      const runs = (report.results ?? []).filter(
        (result) =>
          result.suite === suite && result.dom === dom && typeof result.peakPssMB === "number"
      );
      if (runs.length === 0) {
        continue;
      }
      const tree = summarize(runs.map((result) => result.peakPssMB));
      const largest = Math.max(...runs.map((result) => result.peakProcessPssMB ?? 0));
      // A failing native-dom run's memory is not held against the budget.
      const failing = (report.results ?? []).some(
        (result) => result.suite === suite && result.dom === dom && runFailed(result)
      );
      const limit =
        dom === "native-dom" && !failing ? baseline.suites?.[suite]?.maxNativePeakPssMB : undefined;
      const over = typeof limit === "number" && tree.median > limit;
      if (over) {
        failures.push(
          `${suite}: native peak PSS ${formatMB(tree.median)} > budget ${formatMB(limit)}`
        );
      }
      rows.push([
        suite,
        dom,
        String(runs.length),
        formatMB(tree.median),
        formatMB(tree.max),
        formatMB(largest),
        typeof limit === "number" ? formatMB(limit) : "-",
        failing ? "failing" : typeof limit === "number" ? (over ? "fail" : "pass") : "-"
      ]);
    }
  }
  if (rows.length === 0) {
    return;
  }
  console.log("\nPeak PSS: the run's process tree, sampled from /proc.");
  printTable(
    [
      "suite",
      "dom",
      "runs",
      "tree median",
      "tree max",
      "largest process",
      "native budget",
      "status"
    ],
    rows
  );
}

function formatMB(value) {
  return `${Math.round(value)} MB`;
}

// Own cost (docs/design/defaults.md, "Performance targets"): environment
// setup plus DOM-library CPU time, from a report made with --own-cost. The
// target is aspirational, so this prints each suite's gap and never fails;
// the wall budgets above remain the regression gate.
function printOwnCost(report, baseline, suites) {
  const target = baseline.ownCostTarget?.minHappyNativeRatio;
  const ownCost = report.ownCost?.suites;
  if (!ownCost) {
    if (typeof target === "number") {
      console.log("\nNo own-cost data in the report; run the harness with --own-cost to check it.");
    }
    return;
  }
  const rows = [];
  for (const suite of suites) {
    // A failing DOM's own cost counts toward no ratio; older reports mark
    // only its runs.
    const usable = (dom) => {
      const summary = ownCost[suite]?.[dom];
      return summary && !summary.failing && !summaryFor(report, suite, dom)?.failing
        ? summary
        : undefined;
    };
    const native = usable("native-dom");
    const happy = usable("happy-dom");
    const jsdom = usable("jsdom");
    if (!native || (!happy && !jsdom)) {
      continue;
    }
    const ratio = happy && native.ownCostMs > 0 ? happy.ownCostMs / native.ownCostMs : undefined;
    // How far native-dom's own cost must fall to meet the target.
    const gap =
      typeof ratio === "number" && typeof target === "number"
        ? native.ownCostMs - happy.ownCostMs / target
        : undefined;
    rows.push([
      suite,
      formatMs(native.ownCostMs),
      `${formatMs(native.environmentMs)} + ${formatMs(native.domCpuMs)}`,
      happy ? formatMs(happy.ownCostMs) : "-",
      typeof ratio === "number" ? `${ratio.toFixed(2)}x` : "-",
      jsdom ? formatMs(jsdom.ownCostMs) : "-",
      jsdom && native.ownCostMs > 0 ? `${(jsdom.ownCostMs / native.ownCostMs).toFixed(2)}x` : "-",
      typeof gap === "number" ? (gap <= 0 ? "met" : `-${formatMs(gap)}`) : "-"
    ]);
  }
  if (rows.length === 0) {
    return;
  }
  console.log(
    `\nOwn cost: environment setup + DOM-library CPU, summed over workers. Target: happy/native >= ${typeof target === "number" ? `${target.toFixed(2)}x` : "-"} (not enforced).`
  );
  printTable(
    [
      "suite",
      "native own",
      "env + dom cpu",
      "happy own",
      "happy/native",
      "jsdom own",
      "jsdom/native",
      "gap to target"
    ],
    rows
  );
}
