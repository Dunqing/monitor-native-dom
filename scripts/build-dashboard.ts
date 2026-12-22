import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { matrix } from "../src/ci-matrix.js";
import { readRealworldRepos } from "../src/realworld-repos.js";

const entries = matrix("all", true).sort((a, b) => a.name.localeCompare(b.name, "en"));
const pins = new Map(readRealworldRepos().map((repo) => [repo.dir, repo]));
const sections = [
  ["Library suites", entries.filter((entry) => entry.kind === "suite" && entry.tier !== "apps")],
  ["Applications", entries.filter((entry) => entry.tier === "apps")],
  ["Browser projects", entries.filter((entry) => entry.kind === "browser")]
] as const;
// "<kind>:<name>" to the pinned checkout on GitHub, for the matrix rows.
const repoLinks: Record<string, string> = {};
const html = sections.map(([title, suites]) => {
  const items = suites.map(({ name, kind, checkout }) => {
    const repo = pins.get(checkout);
    if (
      !repo ||
      !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo.url) ||
      !/^[a-f0-9]{40}$/.test(repo.commit) ||
      !/^[\w.-]+$/.test(name)
    )
      throw new Error(`Unexpected suite pin: ${checkout}`);
    const href = `${repo.url.replace(/\.git$/, "")}/tree/${repo.commit}`;
    repoLinks[`${kind}:${name}`] = href;
    return `<li><a href="${href}"><span>${name}</span><code>${repo.commit.slice(0, 7)}</code></a></li>`;
  });
  return `<section><h2>${title} <small>${suites.length}</small></h2><ul>${items.join("")}</ul></section>`;
});
const dir = "tmp/dashboard-site";
mkdirSync(dir, { recursive: true });
for (const file of [
  "dashboard.js",
  "cpu-breakdown.js",
  "trends.js",
  "experiments.js",
  "info.js",
  "dashboard.css",
  "favicon.svg",
  "apple-touch-icon.png",
  "social-card.png"
])
  copyFileSync(`dashboard/${file}`, `${dir}/${file}`);
const page = readFileSync("dashboard/index.html", "utf8")
  .replace("<!--ENTRY_COUNT-->", String(entries.length))
  .replace("<!--SUITE_INDEX-->", html.join("\n"))
  .replace("<!--PROJECT_REPOS-->", JSON.stringify(repoLinks).replaceAll("<", "\\u003c"));
writeFileSync(`${dir}/index.html`, page);
