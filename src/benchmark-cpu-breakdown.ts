// Shrinks a benchmark job's saved CPU profiles (benchmark.ts --save-profiles) into a CPU
// breakdown per DOM for the dashboard: how much of the test workers' on-CPU time ran the DOM,
// the test runner, the tests and app, other dependencies, Node and V8. Only these totals are
// kept: the result goes to the public data branch.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

interface CallFrame {
  functionName: string;
  url: string;
}
interface ProfileNode {
  id: number;
  callFrame: CallFrame;
  children?: number[];
}
interface CpuProfile {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
}

export const categories = [
  "native-dom",
  "happy-dom",
  "jsdom",
  "test runner",
  "tests & app",
  "dependencies",
  "node",
  "v8 / gc"
] as const;
export type Category = (typeof categories)[number];

export interface CpuBreakdown {
  /** Test-worker profiles counted. */
  workers: number;
  /** On-CPU time of those workers, idle time excluded. */
  totalMs: number;
  categories: readonly string[];
  /** Self time per category, in the order of `categories`. */
  totals: number[];
}

export interface CpuBreakdownFile {
  version: 2;
  doms: Record<string, CpuBreakdown>;
}

const doms = ["native-dom", "happy-dom", "jsdom"] as const;

function packagePath(url: string) {
  const path = url.replace(/^file:\/\//, "");
  const modules = path.lastIndexOf("/node_modules/");
  return modules >= 0 ? path.slice(modules + "/node_modules/".length) : undefined;
}

export function categoryOf({ functionName, url }: CallFrame): Category {
  if (!url) {
    return /^\((garbage collector|program|root)\)$/.test(functionName) ? "v8 / gc" : "node";
  }
  if (url.startsWith("node:")) return "node";
  const path = packagePath(url);
  if (path === undefined) return "tests & app";
  const pkg = /^(@[^/]+\/[^/]+|[^/]+)/.exec(path)?.[1] ?? "";
  // Installed as @native-dom/* (the environment, the runtime and native-core).
  if (/^@native-dom\//.test(pkg)) return "native-dom";
  if (/happy-dom/.test(pkg)) return "happy-dom";
  if (/^(jsdom|jest-environment-jsdom)$/.test(pkg)) return "jsdom";
  if (/^(vitest|@vitest\/|vite$|vite-node|tinypool|tinyspy|jest|@jest\/|jest-)/.test(pkg))
    return "test runner";
  return "dependencies";
}

const domCategories = new Set<Category>(doms);

// A frame from a file, as opposed to native code, V8 builtins and Node's own modules.
const isUserland = (url: string) => url.startsWith("file://") || url.startsWith("/");

/** Adds one profile's self time per category to `totals`; returns its on-CPU ms. */
function addProfile(totals: number[], profile: CpuProfile) {
  const byId = new Map(profile.nodes.map((entry) => [entry.id, entry]));
  const parent = new Map<number, number>();
  for (const entry of profile.nodes)
    for (const child of entry.children ?? []) parent.set(child, entry.id);
  const self = new Map<number, number>();
  // Each sample lasts until the next one: V8 records the gap before it.
  for (let index = 0; index < profile.samples.length; index++) {
    const ms = (profile.timeDeltas[index + 1] ?? 0) / 1000;
    if (ms > 0) self.set(profile.samples[index], (self.get(profile.samples[index]) ?? 0) + ms);
  }
  let cpu = 0;
  for (const [id, ms] of self) {
    const leaf = byId.get(id);
    if (!leaf || leaf.callFrame.functionName === "(idle)") continue;
    // Native code (native-dom's Rust), V8 builtins and Node's own modules count toward the
    // nearest file that called them, as own cost does; "node" is what no file called.
    let owner: number | undefined = id;
    while (owner !== undefined && !isUserland(byId.get(owner)!.callFrame.url))
      owner = parent.get(owner);
    let category =
      owner === undefined ? categoryOf(leaf.callFrame) : categoryOf(byId.get(owner)!.callFrame);
    if (/^\((garbage collector|program)\)$/.test(leaf.callFrame.functionName)) category = "v8 / gc";
    // A dependency the DOM calls (jsdom's parse5, cssstyle, nwsapi...) is the DOM's work. Only
    // through other dependencies: React run from a jsdom event's listener stays a dependency.
    if (category === "dependencies") {
      for (let current = parent.get(owner!); current !== undefined; current = parent.get(current)) {
        const caller = categoryOf(byId.get(current)!.callFrame);
        if (domCategories.has(caller)) category = caller;
        if (caller !== "dependencies") break;
      }
    }
    totals[categories.indexOf(category)] += ms;
    cpu += ms;
  }
  return cpu;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

/** Counts the test-worker profiles in one directory (one DOM of one project). */
export function cpuBreakdown(directory: string): CpuBreakdown | undefined {
  const files = readdirSync(directory);
  const marked = new Set(
    files
      .filter((file) => file.endsWith(".vitest-worker") || file.endsWith(".jest-worker"))
      .map((file) => file.split(".")[0])
  );
  const totals = new Array<number>(categories.length).fill(0);
  let workers = 0;
  let totalMs = 0;
  for (const file of files.filter((name) => name.endsWith(".cpuprofile")).sort()) {
    // CPU.<date>.<time>.<pid>.<thread>.<sequence>.cpuprofile; only marked test workers count.
    if (marked.size && !marked.has(file.split(".")[3])) continue;
    let profile: CpuProfile;
    try {
      profile = JSON.parse(readFileSync(join(directory, file), "utf8"));
    } catch {
      continue;
    }
    if (!Array.isArray(profile.nodes) || !Array.isArray(profile.samples)) continue;
    totalMs += addProfile(totals, profile);
    workers++;
  }
  if (!workers || totalMs <= 0) return;
  return { workers, totalMs: round(totalMs), categories, totals: totals.map(round) };
}

/**
 * One file per project: the breakdown of each saved DOM, from <profiles>/<side>/<suite>-<dom>/.
 * The A/A and realmPool sides are never saved, so each DOM appears once.
 */
export function projectCpuBreakdowns(profiles: string) {
  const result: Record<string, CpuBreakdown> = {};
  if (!existsSync(profiles)) return result;
  for (const side of readdirSync(profiles)) {
    const sideDir = join(profiles, side);
    if (!statSync(sideDir).isDirectory()) continue;
    for (const run of readdirSync(sideDir)) {
      const dom = /-(native-dom|happy-dom|jsdom)$/.exec(run)?.[1];
      if (!dom) continue;
      const breakdown = cpuBreakdown(join(sideDir, run));
      if (breakdown) result[dom] = breakdown;
    }
  }
  return result;
}

/**
 * The publish job's copy of a measure job's file: the measure job runs the suite's code, so
 * the file is rebuilt from the expected shape only, or dropped.
 */
export function sanitizeCpuBreakdowns(data: unknown): CpuBreakdownFile | undefined {
  if (!data || typeof data !== "object" || (data as { version?: unknown }).version !== 2) return;
  const input = (data as { doms?: Record<string, unknown> }).doms ?? {};
  const ms = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? round(value) : undefined;
  const result: Record<string, CpuBreakdown> = {};
  for (const dom of doms) {
    const breakdown = input[dom] as Partial<CpuBreakdown> | undefined;
    if (!breakdown || typeof breakdown !== "object") continue;
    const { workers, totals } = breakdown;
    const totalMs = ms(breakdown.totalMs);
    if (
      !Number.isSafeInteger(workers) ||
      workers! <= 0 ||
      !totalMs ||
      JSON.stringify(breakdown.categories) !== JSON.stringify(categories) ||
      !Array.isArray(totals) ||
      totals.length !== categories.length ||
      totals.some((value) => ms(value) === undefined)
    )
      continue;
    result[dom] = { workers: workers!, totalMs, categories, totals: totals.map((v) => ms(v)!) };
  }
  return Object.keys(result).length ? { version: 2, doms: result } : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "--sanitize") {
    const [input, output] = rest;
    if (!input || !output) throw new Error("usage: benchmark-cpu-breakdown --sanitize <in> <out>");
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(input, "utf8"));
    } catch {}
    const clean = sanitizeCpuBreakdowns(data);
    if (clean) writeFileSync(output, `${JSON.stringify(clean)}\n`);
    else console.log("cpu breakdown: nothing valid to publish");
    process.exit(0);
  }
  const [profiles, output] = [first, ...rest];
  if (!profiles || !output) throw new Error("usage: benchmark-cpu-breakdown <profiles> <out.json>");
  const result = projectCpuBreakdowns(profiles);
  if (Object.keys(result).length) {
    const file: CpuBreakdownFile = { version: 2, doms: result };
    writeFileSync(output, `${JSON.stringify(file)}\n`);
    console.log(
      `cpu breakdown: ${Object.entries(result)
        .map(([dom, entry]) => `${dom} ${entry.workers} workers, ${entry.totalMs} ms`)
        .join("; ")}`
    );
  } else console.log("cpu breakdown: no worker profiles");
}
