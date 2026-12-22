// "Where CPU time goes" for an opened project: src/benchmark-cpu-breakdown.ts counts each DOM's
// test-worker CPU profiles by whose code ran, and the publish job stores the file beside
// results.json.
const base = "https://raw.githubusercontent.com/Dunqing/monitor-native-dom/benchmark-data/";
const doms = ["native-dom", "happy-dom", "jsdom"];
const pathPattern = /^cpu-breakdown\/(\d+)\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;

/** The project's breakdown file on the data branch, when its job published one for this run. */
export function cpuBreakdownPath(run, projectName, kind) {
  const entry = run.projects?.find(({ name, kind: k }) => name === projectName && k === kind);
  const match = pathPattern.exec(entry?.cpuBreakdown ?? "");
  return match && match[1] === String(run.id) ? entry.cpuBreakdown : undefined;
}

const cache = new Map();
function load(path) {
  if (!cache.has(path)) {
    const request = fetch(base + path)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data) => {
        if (data?.version !== 2 || typeof data.doms !== "object")
          throw new Error("Unknown CPU breakdown format");
        return data;
      });
    // A failed request is retried the next time the project opens.
    request.catch(() => cache.delete(path));
    cache.set(path, request);
  }
  return cache.get(path);
}

export const seconds = (ms) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} s` : `${Math.round(ms)} ms`;
export const percent = (part, whole) => {
  const value = whole ? (part / whole) * 100 : 0;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)}%`;
};

/** Renders the section into `box` once the file loads. */
export function renderCpuBreakdown(box, path, create) {
  const heading = () => create("h3", "Where CPU time goes");
  box.replaceChildren(heading(), create("p", "Loading…", "cpu-note"));
  load(path).then(
    (data) => draw(box, data, create, heading),
    () =>
      box.replaceChildren(
        heading(),
        create("p", "Could not load the CPU breakdown. Reopen the project to retry.", "cpu-note")
      )
  );
}

function draw(box, data, create, heading) {
  const entries = doms.filter((dom) => data.doms[dom]).map((dom) => [dom, data.doms[dom]]);
  if (!entries.length) return box.replaceChildren();
  const categories = entries[0][1].categories;
  const largest = Math.max(...entries.map(([, entry]) => entry.totalMs));
  const bars = create("div", undefined, "cpu-bars");
  for (const [dom, entry] of entries) {
    const line = create("div", undefined, "cpu-bar-line");
    const name = create("span", dom, "cpu-bar-name");
    name.title = `${entry.workers} test worker${entry.workers === 1 ? "" : "s"}`;
    const track = create("span", undefined, "cpu-bar-track");
    const fill = create("span", undefined, "cpu-bar-fill");
    fill.style.width = `${(entry.totalMs / largest) * 100}%`;
    entry.totals.forEach((ms, category) => {
      if (ms <= 0) return;
      const part = create("span", undefined, `cpu-part cat-${category}`);
      part.style.width = `${(ms / entry.totalMs) * 100}%`;
      part.title = `${categories[category]}: ${seconds(ms)} (${percent(ms, entry.totalMs)})`;
      fill.append(part);
    });
    track.append(fill);
    const own = entry.totals[categories.indexOf(dom)] ?? 0;
    const figure = create("span", undefined, "cpu-bar-value");
    figure.append(
      create("strong", seconds(entry.totalMs)),
      ` · ${dom}'s code ${percent(own, entry.totalMs)}`
    );
    line.append(name, track, figure);
    bars.append(line);
  }
  const legend = create("ul", undefined, "legend cpu-legend");
  categories.forEach((category, index) => {
    if (!entries.some(([, entry]) => entry.totals[index] > 0)) return;
    const item = create("li");
    const key = create("span", undefined, `cpu-key cat-${index}`);
    key.setAttribute("aria-hidden", "true");
    item.append(key, category);
    legend.append(item);
  });
  const why = create(
    "p",
    "These shares won't match DOM + setup above: the two measure different things. DOM + setup adds up everything done to set up the environment for each test file, loading its modules included and, for Vitest, waiting too. Here a DOM's share is only the CPU time its own code ran; the rest of the setup is under the other colours.",
    "cpu-note"
  );
  const note = create(
    "p",
    "On-CPU time of every test worker in one profiled run per DOM, split by whose code ran; the bars share one scale. The profiler slows code down, so compare the shares, not the totals with the timed results. Native code and Node built-ins count toward the code that called them, and a library a DOM calls counts as that DOM.",
    "cpu-note"
  );
  box.replaceChildren(heading(), bars, legend, why, note);
}
