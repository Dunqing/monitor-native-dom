// The nightly workflow's jobs (native-dom's docs/design/regression-ci.md, tier 2): suites
// grouped by checkout, so a job sets up one checkout, large ones split with --shard, and
// paired timing for the suites short enough to run several times in one job.
//
//   tsx src/nightly-plan.ts            prints the matrix as JSON
//
// plan() throws when a suite or browser-mode project is in no job, or in two, so a new
// suite can't be left out of the nightly run.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { browserProjects, setupKey } from "./ci-matrix.js";
import { projectRoot, realworldRoot } from "./realworld-native-dom.js";
import { readRealworldRepos } from "./realworld-repos.js";
import { suites } from "./realworld-suites.js";

interface Group {
  id: string;
  suites?: string[];
  browser?: string[];
  /** Runs the group as this many --shard jobs. */
  shards?: number;
  /**
   * Paired timing rounds: last night's build, tonight's and tonight's again, after a warmup
   * round. Only for suites of about 8 s to 2 min (shorter ones' A/A reaches 9%); rounds keep
   * the job under about 15 min.
   */
  pairedRounds?: number;
  /** The group's suites to time in pairs, when not all of them. */
  pairedSuites?: string[];
}

// Sizes from realworld-baselines.json (native-dom medians on a 4-core machine).
export const groups: Group[] = [
  {
    id: "tanstack-query",
    suites: [
      "tanstack-react-query",
      "tanstack-solid-query",
      "tanstack-lit-query",
      "tanstack-query-core"
    ],
    pairedRounds: 5,
    pairedSuites: ["tanstack-react-query"]
  },
  { id: "tldraw", suites: ["tldraw-editor", "tldraw-ui"], pairedRounds: 3 },
  { id: "vueuse", suites: ["vueuse"], pairedRounds: 5 },
  { id: "gitbutler", suites: ["gitbutler"], pairedRounds: 5 },
  ...[
    "nuxt-ui",
    "element-plus",
    "reka-ui-core",
    "mui-material",
    "lexical",
    "mantine",
    "react-hook-form",
    "radix-ui",
    "tiptap",
    "svelte",
    "directus",
    "chatwoot"
  ].map((name) => ({ id: name, suites: [name] })),
  // About 11 min alone; two shards keep each job under 15 with setup.
  { id: "ariakit", suites: ["ariakit"], shards: 2 },
  { id: "n8n", suites: ["n8n"], shards: 4 },
  { id: "mattermost", suites: ["mattermost"], shards: 2 },
  { id: "element-web", suites: ["element-web"], shards: 2 },
  { id: "browser-1", browser: ["vuetify", "bits-ui", "umbraco-ui", "bootstrap"] },
  { id: "browser-2", browser: ["preact", "vueuse", "base-ui-solid", "base-ui-solid-reuse"] }
];

export interface NightlyEntry {
  kind: "suite" | "browser";
  name: string;
  /** "i/n" for one shard of a split suite. */
  shard?: string;
}

export interface NightlyJob {
  /** Unique in the matrix; a shard's id ends in -<i>of<n>. */
  id: string;
  /** The checkouts the job sets up, space-separated, as bench:real:setup takes them. */
  checkouts: string;
  /** The checkouts' directories under the real-world root, newline-separated, for the cache. */
  cachePaths: string;
  /** Changes when any of the job's checkouts' pins or setup scripts change. */
  cacheKey: string;
  entries: NightlyEntry[];
  /** Suites to time in pairs, comma-separated; empty for none. */
  paired: string;
  pairedRounds: number;
  /** Frees runner disk first: the apps need tens of GB. */
  large: boolean;
}

export function plan(): NightlyJob[] {
  const repos = readRealworldRepos();
  const projects = browserProjects(
    readFileSync(join(projectRoot, "src", "browser-mode.ts"), "utf8")
  );
  const checkoutOf = (entry: NightlyEntry): string => {
    if (entry.kind === "browser") {
      const project = projects.find((candidate) => candidate.name === entry.name);
      if (!project) throw new Error(`nightly-plan: unknown browser-mode project ${entry.name}`);
      return project.checkout;
    }
    const suite = suites.find((candidate) => candidate.name === entry.name);
    if (!suite) throw new Error(`nightly-plan: unknown suite ${entry.name}`);
    return relative(realworldRoot, suite.cwd).split(sep)[0]!;
  };
  const keyOf = (checkout: string) => {
    const repo = repos.find((candidate) => candidate.dir === checkout);
    if (!repo) throw new Error(`${checkout} is not in benchmarks/realworld-repos.json`);
    const script = readFileSync(
      join(projectRoot, "benchmarks", "realworld-setup", `${checkout}.sh`),
      "utf8"
    );
    return setupKey(repo, script);
  };

  const seen = new Map<string, string>();
  const jobs: NightlyJob[] = [];
  for (const group of groups) {
    const entries: NightlyEntry[] = [
      ...(group.suites ?? []).map((name) => ({ kind: "suite" as const, name })),
      ...(group.browser ?? []).map((name) => ({ kind: "browser" as const, name }))
    ];
    for (const entry of entries) {
      const key = `${entry.kind}:${entry.name}`;
      if (seen.has(key)) {
        throw new Error(`nightly-plan: ${key} is in ${seen.get(key)} and ${group.id}`);
      }
      seen.set(key, group.id);
    }
    const checkouts = [...new Set(entries.map(checkoutOf))].sort();
    const cacheKey = createHash("sha256")
      .update(checkouts.map((checkout) => `${checkout}:${keyOf(checkout)}`).join("\n"))
      .digest("hex")
      .slice(0, 16);
    const large = (group.suites ?? []).some(
      (name) => suites.find((suite) => suite.name === name)?.tier === "apps"
    );
    const shards = group.shards ?? 1;
    for (let shard = 1; shard <= shards; shard++) {
      jobs.push({
        id: shards > 1 ? `${group.id}-${shard}of${shards}` : group.id,
        checkouts: checkouts.join(" "),
        cachePaths: [
          ...checkouts.map((checkout) => `${realworldRoot}/${checkout}`),
          ...checkouts.map((checkout) => `${realworldRoot}/.setup/${checkout}.json`),
          `${realworldRoot}/deps`
        ].join("\n"),
        cacheKey: `${group.id}-${cacheKey}`,
        entries: entries.map((entry) =>
          shards > 1 ? { ...entry, shard: `${shard}/${shards}` } : entry
        ),
        paired: group.pairedRounds ? (group.pairedSuites ?? group.suites ?? []).join(",") : "",
        pairedRounds: group.pairedRounds ?? 0,
        large
      });
    }
  }

  const missing = [
    ...suites.map((suite) => `suite:${suite.name}`),
    ...projects.map((project) => `browser:${project.name}`)
  ].filter((key) => !seen.has(key));
  if (missing.length > 0) {
    throw new Error(`nightly-plan: not in any job: ${missing.join(", ")}`);
  }
  return jobs;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop()!)) {
  console.log(JSON.stringify(plan()));
}
