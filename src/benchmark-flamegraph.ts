// Shrinks a benchmark job's saved CPU profiles (benchmark.ts --save-profiles) into one small
// call tree per DOM for the dashboard's flamegraph. Every test worker's profile is merged by
// call path, frames under a share of the total are folded into their parent's "other" node,
// and only function names, shortened source paths, categories and times are kept: the result
// goes to the public data branch.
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

/** A merged call-tree node: [name, category index, self ms, children]. The name is the
 * function name, then a tab and its short source path when it has one. */
export type FlameNode = [string, number, number, FlameNode[]];

export interface Flamegraph {
  version: 1;
  /** Test-worker profiles merged into the tree. */
  workers: number;
  /** On-CPU time of those workers, idle time excluded. */
  totalMs: number;
  /** Frames under this share of totalMs are folded into "(smaller frames)". */
  share: number;
  categories: readonly string[];
  root: FlameNode;
}

/** A source path short enough to publish: a package-relative or project-relative path. */
export function shortPath(url: string): string {
  if (!url) return "";
  if (url.startsWith("node:")) return url;
  let path = url.replace(/^file:\/\//, "").replace(/[?#].*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {}
  const modules = path.lastIndexOf("/node_modules/");
  if (modules >= 0) return path.slice(modules + "/node_modules/".length);
  // Project files: drop the checkout root (/home/runner/realworld/<checkout>/...).
  const realworld = /\/realworld\/[^/]+\/(.*)$/.exec(path);
  if (realworld) return realworld[1];
  return path.split("/").filter(Boolean).slice(-3).join("/");
}

export function categoryOf({ functionName, url }: CallFrame): Category {
  if (!url) {
    return /^\((garbage collector|program|root)\)$/.test(functionName) ? "v8 / gc" : "node";
  }
  if (url.startsWith("node:")) return "node";
  const path = shortPath(url);
  const pkg = /^(@[^/]+\/[^/]+|[^/]+)/.exec(path)?.[1] ?? "";
  if (!url.includes("/node_modules/")) return "tests & app";
  // Installed as @native-dom/* (the environment, the runtime and native-core).
  if (/^@native-dom\//.test(pkg)) return "native-dom";
  if (/happy-dom/.test(pkg)) return "happy-dom";
  if (/^(jsdom|jest-environment-jsdom)$/.test(pkg)) return "jsdom";
  if (/^(vitest|@vitest\/|vite$|vite-node|tinypool|tinyspy|jest|@jest\/|jest-)/.test(pkg))
    return "test runner";
  return "dependencies";
}

const domCategories = new Set<Category>(["native-dom", "happy-dom", "jsdom"]);

interface Building {
  name: string;
  category: number;
  self: number;
  children: Map<string, Building>;
}

const node = (name: string, category: number): Building => ({
  name,
  category,
  self: 0,
  children: new Map()
});

function addProfile(root: Building, profile: CpuProfile) {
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
    const path: CallFrame[] = [];
    for (
      let current: number | undefined = id;
      current !== undefined;
      current = parent.get(current)
    ) {
      const frame = byId.get(current)!.callFrame;
      if (frame.functionName !== "(root)") path.push(frame);
    }
    let target = root;
    // A dependency the DOM calls (jsdom's parse5, cssstyle, nwsapi...) is the DOM's work.
    let caller: Category | undefined;
    for (const frame of path.reverse()) {
      let category = categoryOf(frame);
      if (domCategories.has(category)) caller = category;
      else if (category === "dependencies" && caller) category = caller;
      const name = frame.functionName || "(anonymous)";
      const where = shortPath(frame.url);
      const key = `${name}\u0000${where}`;
      let child = target.children.get(key);
      if (!child) {
        child = node(where ? `${name}\t${where}` : name, categories.indexOf(category));
        target.children.set(key, child);
      }
      target = child;
    }
    target.self += ms;
    cpu += ms;
  }
  return cpu;
}

function total(entry: Building): number {
  let sum = entry.self;
  for (const child of entry.children.values()) sum += total(child);
  return sum;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

const maxNodes = 15_000;
const count = (node: FlameNode): number => node[3].reduce((sum, child) => sum + count(child), 1);

function prune(entry: Building, minimum: number, depth: number): FlameNode {
  const kept: FlameNode[] = [];
  let folded = 0;
  const children = [...entry.children.values()]
    .map((child) => [child, total(child)] as const)
    .sort((a, b) => b[1] - a[1]);
  for (const [child, sum] of children) {
    if (sum < minimum || depth >= 80) folded += sum;
    else kept.push(prune(child, minimum, depth + 1));
  }
  if (folded > 0 && folded >= minimum)
    kept.push(["(smaller frames)", entry.category, round(folded), []]);
  else entry.self += folded;
  return [entry.name, entry.category, round(entry.self), kept];
}

/** Merges the test-worker profiles in one directory (one DOM of one project). */
export function flamegraph(directory: string, share = 0.002): Flamegraph | undefined {
  const files = readdirSync(directory);
  const marked = new Set(
    files
      .filter((file) => file.endsWith(".vitest-worker") || file.endsWith(".jest-worker"))
      .map((file) => file.split(".")[0])
  );
  const root = node("all workers", categories.indexOf("v8 / gc"));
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
    totalMs += addProfile(root, profile);
    workers++;
  }
  if (!workers || totalMs <= 0) return;
  // A deep profile can keep too many frames at the default share: fold more until it fits.
  let tree = prune(root, totalMs * share, 0);
  while (count(tree) > maxNodes && share < 0.05) {
    share *= 2;
    tree = prune(root, totalMs * share, 0);
  }
  return { version: 1, workers, totalMs: round(totalMs), share, categories, root: tree };
}

/**
 * One file per project: the flamegraph of each saved DOM, from <profiles>/<side>/<suite>-<dom>/.
 * The A/A and realmPool sides are never saved, so each DOM appears once.
 */
export function projectFlamegraphs(profiles: string) {
  const doms: Record<string, Flamegraph> = {};
  if (!existsSync(profiles)) return doms;
  for (const side of readdirSync(profiles)) {
    const sideDir = join(profiles, side);
    if (!statSync(sideDir).isDirectory()) continue;
    for (const run of readdirSync(sideDir)) {
      const dom = /-(native-dom|happy-dom|jsdom)$/.exec(run)?.[1];
      if (!dom) continue;
      const graph = flamegraph(join(sideDir, run));
      if (graph) doms[dom] = graph;
    }
  }
  return doms;
}

const limits = { nodes: 20_000, depth: 100, name: 300 };

/**
 * The publish job's copy of a measure job's file: the measure job runs the suite's code, so
 * the file is rebuilt from the expected shape only, within size limits, or dropped.
 */
export function sanitizeFlamegraphs(
  data: unknown
): { version: 1; doms: Record<string, Flamegraph> } | undefined {
  if (!data || typeof data !== "object" || (data as { version?: unknown }).version !== 1) return;
  const doms: Record<string, Flamegraph> = {};
  const input = (data as { doms?: Record<string, unknown> }).doms ?? {};
  const ms = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? round(value) : undefined;
  for (const dom of ["native-dom", "happy-dom", "jsdom"]) {
    const graph = input[dom] as Partial<Flamegraph> | undefined;
    if (!graph || typeof graph !== "object") continue;
    let count = 0;
    const clean = (value: unknown, depth: number): FlameNode | undefined => {
      if (!Array.isArray(value) || value.length !== 4 || ++count > limits.nodes) return;
      const [name, category, self, children] = value;
      if (typeof name !== "string" || !Number.isInteger(category)) return;
      if (category < 0 || category >= categories.length || ms(self) === undefined) return;
      if (!Array.isArray(children) || (depth >= limits.depth && children.length)) return;
      const kept: FlameNode[] = [];
      for (const child of children) {
        const node = clean(child, depth + 1);
        if (!node) return;
        kept.push(node);
      }
      return [name.slice(0, limits.name), category, ms(self)!, kept];
    };
    const root = clean(graph.root, 0);
    const workers = graph.workers;
    const totalMs = ms(graph.totalMs);
    const share = graph.share;
    if (
      !root ||
      typeof share !== "number" ||
      !(share >= 0 && share < 1) ||
      !Number.isSafeInteger(workers) ||
      workers! <= 0 ||
      !totalMs ||
      JSON.stringify(graph.categories) !== JSON.stringify(categories)
    )
      continue;
    doms[dom] = { version: 1, workers: workers!, totalMs, share, categories, root };
  }
  return Object.keys(doms).length ? { version: 1, doms } : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "--sanitize") {
    const [input, output] = rest;
    if (!input || !output) throw new Error("usage: benchmark-flamegraph --sanitize <in> <out>");
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(input, "utf8"));
    } catch {}
    const clean = sanitizeFlamegraphs(data);
    if (clean) writeFileSync(output, `${JSON.stringify(clean)}\n`);
    else console.log("flamegraph: no valid flamegraph to publish");
    process.exit(0);
  }
  const [profiles, output] = [first, ...rest];
  if (!profiles || !output) throw new Error("usage: benchmark-flamegraph <profiles> <output.json>");
  const doms = projectFlamegraphs(profiles);
  if (Object.keys(doms).length) {
    writeFileSync(output, `${JSON.stringify({ version: 1, doms })}\n`);
    console.log(
      `flamegraph: ${Object.entries(doms)
        .map(([dom, graph]) => `${dom} ${graph.workers} workers, ${graph.totalMs} ms`)
        .join("; ")}`
    );
  } else console.log("flamegraph: no worker profiles");
}
