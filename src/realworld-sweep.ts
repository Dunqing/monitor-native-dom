// Eligibility sweep: one run per side of each Vitest suite, pass/fail and test counts only.
//
//   bench:real:sweep [--suite=a,b] [--sides=native-dom,realm,happy-dom-vm,jsdom-vm] [--out=<dir>]
//
// A suite is eligible when every side passes and reports the same executed test set
// (same total and skipped counts). Runs one after another; no timing is reported.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { suites } from "./realworld-suites.js";
import { splitOption } from "./cli.js";

const sideArgs = {
  "native-dom": ["--dom=native-dom"],
  realm: ["--dom=native-dom", "--pool=vmThreads"],
  "happy-dom-vm": ["--dom=happy-dom", "--pool=vmThreads"],
  "jsdom-vm": ["--dom=jsdom", "--pool=vmThreads"]
} as const;
type Side = keyof typeof sideArgs;

interface Counts {
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  total: number;
}
interface Cell {
  pass: boolean;
  exitCode: number | null;
  tests?: Counts;
  unhandledErrors?: boolean;
  failedTests?: string[];
  note?: string;
}

let names: string[] = [];
let sides = Object.keys(sideArgs) as Side[];
let out = resolve(process.env.INIT_CWD ?? process.cwd(), "tmp/sweep");
for (const arg of process.argv.slice(2)) {
  const [name, value] = splitOption(arg);
  if (name === "--suite") names = value.split(",").filter(Boolean);
  else if (name === "--sides") sides = value.split(",") as Side[];
  else if (name === "--out") out = resolve(process.env.INIT_CWD ?? process.cwd(), value);
  else if (arg !== "--") throw new Error(`Unknown argument: ${arg}`);
}
for (const side of sides) {
  if (!(side in sideArgs)) throw new Error(`Unknown side ${side}`);
}
mkdirSync(out, { recursive: true });

// Vitest suites with a happy-dom and a jsdom command, extended and apps tiers included.
const candidates = suites.filter(
  (suite) =>
    (suite.runner ?? "vitest") === "vitest" &&
    suite.commands["happy-dom"] &&
    suite.commands.jsdom &&
    (names.length === 0 || names.includes(suite.name))
);

const rows: Record<string, Partial<Record<Side, Cell>>> = {};
for (const suite of candidates) {
  rows[suite.name] = {};
  for (const side of sides) {
    const file = join(out, `${suite.name}.${side}.json`);
    console.log(`== ${suite.name} / ${side}`);
    const run = spawnSync(
      "pnpm",
      [
        "exec",
        "tsx",
        "src/realworld.ts",
        `--suite=${suite.name}`,
        "--extended",
        "--apps",
        ...sideArgs[side],
        "--runs=1",
        "--warmup=0",
        `--json=${file}`
      ],
      { stdio: ["ignore", "inherit", "inherit"], encoding: "utf8" }
    );
    rows[suite.name][side] = readCell(file, run.status);
  }
  writeFileSync(join(out, "sweep.json"), `${JSON.stringify(rows, null, 2)}\n`);
}
printTable();

function readCell(file: string, status: number | null): Cell {
  try {
    const report = JSON.parse(readFileSync(file, "utf8")) as {
      results: {
        exitCode: number | null;
        tests?: Counts;
        unhandledErrors: boolean;
        failedTests: string[];
      }[];
    };
    const result = report.results[0];
    if (!result) return { pass: false, exitCode: status, note: "no result" };
    return {
      pass: result.exitCode === 0 && !result.unhandledErrors,
      exitCode: result.exitCode,
      tests: result.tests,
      unhandledErrors: result.unhandledErrors,
      failedTests: result.failedTests.slice(0, 5)
    };
  } catch {
    return { pass: false, exitCode: status, note: "no report" };
  }
}

function printTable(): void {
  const lines = ["suite | " + sides.join(" | ") + " | eligible"];
  for (const [suite, cells] of Object.entries(rows)) {
    const shown = sides.map((side) => {
      const cell = cells[side];
      const tests = cell?.tests
        ? `${cell.tests.passed}/${cell.tests.total}s${cell.tests.skipped}`
        : "-";
      return `${cell?.pass ? "pass" : "FAIL"} ${tests}`;
    });
    const keys = new Set(
      sides.map((side) => {
        const t = cells[side]?.tests;
        return t ? `${t.total}/${t.skipped}` : "?";
      })
    );
    const eligible = sides.every((side) => cells[side]?.pass) && keys.size === 1;
    lines.push(`${suite} | ${shown.join(" | ")} | ${eligible ? "yes" : "no"}`);
  }
  console.log(lines.join("\n"));
}
