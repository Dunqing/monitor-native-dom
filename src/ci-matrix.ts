// The GitHub Actions matrix: one entry per real-world suite and per
// browser-mode project, with the checkout it runs in and a key for caching that
// checkout's setup.
//
//   tsx src/ci-matrix.ts [all | <name>,<name>,...]
//
// A name selects every suite and browser-mode project of that name; prefix it
// with suite: or browser: to select one kind only (vueuse is both). Prints the
// entries as JSON.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { projectRoot, realworldRoot } from "./realworld-native-dom.js";
import { readRealworldRepos, type RealworldRepo } from "./realworld-repos.js";
import { readPlan, suitePlan } from "./benchmark.js";
import { suites } from "./realworld-suites.js";

export interface MatrixEntry {
  /** Unique in the matrix: <kind>-<name>. */
  id: string;
  kind: "suite" | "browser";
  name: string;
  checkout: string;
  /** The suite's tier; browser-mode projects have none. */
  tier?: string;
  /** Changes when the checkout's pin or setup script changes. */
  setupKey: string;
  /**
   * Benchmark matrices: the parts the entry is measured in, one job each: 1..n for a suite
   * the plan splits, [0] (one job, the whole suite) otherwise.
   */
  parts?: number[];
}

/** The browser-mode projects and their checkouts, as browser-mode.ts lists them. */
export function browserProjects(source: string): { name: string; checkout: string }[] {
  return [...source.matchAll(/^ +name: "([^"]+)",\n +checkout: "([^"]+)",$/gm)].map(
    ([, name, checkout]) => ({ name, checkout })
  );
}

/** The stamp realworld-setup.ts writes for a set-up checkout. */
export function setupKey(repo: RealworldRepo, script: string): string {
  return createHash("sha256").update(JSON.stringify(repo)).update(script).digest("hex");
}

/**
 * The entries of `selection`; with `benchmark`, only those benchmark.ts measures: the suites
 * benchmarks/benchmark-plan.json plans and the browser-mode projects its notBenchmarked doesn't list.
 */
export function matrix(selection: string, benchmark = false): MatrixEntry[] {
  const repos = readRealworldRepos();
  const keyOf = (checkout: string) => {
    const repo = repos.find((candidate) => candidate.dir === checkout);
    if (!repo) {
      throw new Error(`${checkout} is not in benchmarks/realworld-repos.json`);
    }
    const script = readFileSync(
      join(projectRoot, "benchmarks", "realworld-setup", `${checkout}.sh`),
      "utf8"
    );
    return setupKey(repo, script).slice(0, 16);
  };
  const all: MatrixEntry[] = [
    ...suites.map((suite) => {
      const checkout = relative(realworldRoot, suite.cwd).split(sep)[0];
      return {
        id: `suite-${suite.name}`,
        kind: "suite" as const,
        name: suite.name,
        checkout,
        tier: suite.tier,
        setupKey: keyOf(checkout)
      };
    }),
    ...browserProjects(readFileSync(join(projectRoot, "src", "browser-mode.ts"), "utf8")).map(
      ({ name, checkout }) => ({
        id: `browser-${name}`,
        kind: "browser" as const,
        name,
        checkout,
        setupKey: keyOf(checkout)
      })
    )
  ];
  const names = selection
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const plan = benchmark ? readPlan() : undefined;
  const measured = (entry: MatrixEntry) =>
    !plan ||
    (entry.kind === "browser"
      ? !plan.notBenchmarked?.[entry.name]
      : suitePlan(plan, entry.name) !== undefined);
  const withParts = (entries: MatrixEntry[]) =>
    plan
      ? entries.map((entry) => {
          const shards = entry.kind === "suite" ? suitePlan(plan, entry.name)?.shards : undefined;
          return {
            ...entry,
            parts: shards && shards > 1 ? Array.from({ length: shards }, (_, i) => i + 1) : [0]
          };
        })
      : entries;
  if (names.length === 0 || names.includes("all")) {
    return withParts(all.filter(measured));
  }
  const selected = all.filter((entry) =>
    names.some((name) => name === entry.name || name === `${entry.kind}:${entry.name}`)
  );
  const unknown = names.filter(
    (name) => !all.some((entry) => name === entry.name || name === `${entry.kind}:${entry.name}`)
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown suite(s) ${unknown.join(", ")}; known: ${all.map((entry) => `${entry.kind}:${entry.name}`).join(", ")}`
    );
  }
  return withParts(selected.filter(measured));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop()!)) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const benchmark = args.includes("--benchmark");
  console.log(
    JSON.stringify(matrix(args.find((arg) => arg !== "--benchmark") ?? "all", benchmark))
  );
}
