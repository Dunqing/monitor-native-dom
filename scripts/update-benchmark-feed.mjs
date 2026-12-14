import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function updateFeed(feed, run) {
  if (feed.version !== 1 || !Array.isArray(feed.runs))
    throw new Error("Unsupported benchmark feed");
  const previous = feed.runs.find(({ id }) => id === run.id);
  if (previous && previous.attempt >= run.attempt) return feed;
  const sorted = [...feed.runs.filter(({ id }) => id !== run.id), run].sort(
    (a, b) => b.number - a.number
  );
  return {
    version: 1,
    runs: [
      ...sorted.filter(({ full }) => full).slice(0, 14),
      ...sorted.filter(({ full }) => !full).slice(0, 5)
    ]
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, source] = process.argv.slice(2);
  const feed = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { version: 1, runs: [] };
  const run = JSON.parse(readFileSync(source, "utf8"));
  const result = updateFeed(feed, run);
  if (result !== feed) writeFileSync(path, `${JSON.stringify(result)}\n`);
}
