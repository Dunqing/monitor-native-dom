// The in-page flamegraph of a project's profiled run: src/benchmark-flamegraph.ts merges every
// test worker's CPU profile per DOM, and the publish job stores the file beside results.json.
const base = "https://raw.githubusercontent.com/Dunqing/monitor-native-dom/benchmark-data/";
const doms = ["native-dom", "happy-dom", "jsdom"];
const pathPattern = /^flamegraphs\/(\d+)\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;

/** The project's flamegraph file on the data branch, when its job published one for this run. */
export function flamegraphPath(run, projectName, kind) {
  const entry = run.projects?.find(({ name, kind: k }) => name === projectName && k === kind);
  const match = pathPattern.exec(entry?.flamegraph ?? "");
  return match && match[1] === String(run.id) ? entry.flamegraph : undefined;
}

/** Nodes with totals and parents, from the file's [name, category, selfMs, children] arrays. */
export function prepare([name, category, self, children], parent) {
  const node = { name, category, self, total: self, parent, children: [] };
  for (const child of children) {
    const prepared = prepare(child, node);
    node.children.push(prepared);
    node.total += prepared.total;
  }
  return node;
}

/**
 * Folds chains of single-child frames outside the DOMs (the test runner's call stack above a
 * test, Node's module loader) into one row, so the chart starts near the work. The folded
 * frames' names stay in `chain` for the tooltip.
 */
export function collapse(node, domCategories) {
  while (
    !domCategories.has(node.category) &&
    node.children.length === 1 &&
    node.children[0].category === node.category &&
    node.self <= node.total * 0.01
  ) {
    const [child] = node.children;
    node.chain = [...(node.chain ?? [node.name]), ...(child.chain ?? [child.name])];
    node.self += child.self;
    node.children = child.children;
    for (const grandchild of node.children) grandchild.parent = node;
    node.name = child.name;
  }
  node.children.forEach((child) => collapse(child, domCategories));
  return node;
}

/** Self time per category index. */
export function categoryTotals(root, count) {
  const totals = new Array(count).fill(0);
  const walk = (node) => {
    totals[node.category] += node.self;
    node.children.forEach(walk);
  };
  walk(root);
  return totals;
}

/**
 * The cells to draw with `focus` filling the width: its ancestors as full-width context rows,
 * then its subtree laid out by total time. x and width are fractions of the chart.
 */
export function layout(focus, minimum = 0.002) {
  const cells = [];
  const ancestors = [];
  for (let node = focus.parent; node; node = node.parent) ancestors.unshift(node);
  ancestors.forEach((node, depth) => cells.push({ node, depth, x: 0, width: 1, context: true }));
  const place = (node, depth, x, width) => {
    cells.push({ node, depth, x, width, context: false });
    let offset = x;
    for (const child of node.children) {
      const share = node.total ? (child.total / node.total) * width : 0;
      if (share >= minimum) place(child, depth + 1, offset, share);
      offset += share;
    }
  };
  place(focus, ancestors.length, 0, 1);
  return cells;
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
        if (data?.version !== 1 || typeof data.doms !== "object")
          throw new Error("Unknown flamegraph format");
        return data;
      });
    // A failed request is retried the next time the project opens.
    request.catch(() => cache.delete(path));
    cache.set(path, request);
  }
  return cache.get(path);
}

const seconds = (ms) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} s` : `${Math.round(ms)} ms`;
const percent = (part, whole) => {
  const value = whole ? (part / whole) * 100 : 0;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)}%`;
};

/**
 * Renders the flamegraph section into `box`. `state` survives re-renders of the table (the
 * selected DOM and the zoomed frame, as child indexes from the root).
 */
export function renderFlamegraph(box, path, state, create) {
  box.replaceChildren(
    create("h3", "Where CPU time goes"),
    create("p", "Loading the flamegraph…", "flame-note")
  );
  load(path).then(
    (data) => draw(box, data, state, create),
    () =>
      box.replaceChildren(
        create("h3", "Where CPU time goes"),
        create("p", "Could not load the flamegraph. Reopen the project to retry.", "flame-note")
      )
  );
}

function draw(box, data, state, create) {
  const available = doms.filter((dom) => data.doms[dom]);
  if (!available.length) return box.replaceChildren();
  const graphs = new Map(
    available.map((dom) => {
      const graph = data.doms[dom];
      const own = new Set(doms.map((dom) => graph.categories.indexOf(dom)));
      const root = collapse(prepare(graph.root), own);
      return [
        dom,
        {
          ...graph,
          root,
          totals: categoryTotals(root, graph.categories.length)
        }
      ];
    })
  );
  const categories = graphs.get(available[0]).categories;
  if (!available.includes(state.dom)) state.dom = available[0];

  const heading = create("h3", "Where CPU time goes");
  const lead = create(
    "p",
    "On-CPU time of every test worker in one profiled run per DOM, split by whose code ran. The bars share one scale.",
    "flame-note"
  );

  // One stacked bar per DOM, on a shared scale: the DOM's own share and everything else.
  const largest = Math.max(...[...graphs.values()].map((graph) => graph.totalMs));
  const bars = create("div", undefined, "flame-bars");
  for (const [dom, graph] of graphs) {
    const line = create("div", undefined, "flame-bar-line");
    const name = create("span", dom, "flame-bar-name");
    name.title = `${graph.workers} test worker${graph.workers === 1 ? "" : "s"} merged`;
    const track = create("span", undefined, "flame-bar-track");
    const fill = create("span", undefined, "flame-bar-fill");
    fill.style.width = `${(graph.totalMs / largest) * 100}%`;
    graph.totals.forEach((ms, category) => {
      if (ms <= 0) return;
      const part = create("span", undefined, `flame-part cat-${category}`);
      part.style.width = `${(ms / graph.totalMs) * 100}%`;
      part.title = `${categories[category]}: ${seconds(ms)} (${percent(ms, graph.totalMs)})`;
      fill.append(part);
    });
    track.append(fill);
    const own = graph.totals[categories.indexOf(dom)] ?? 0;
    const figure = create("span", undefined, "flame-bar-value");
    figure.append(
      create("strong", seconds(graph.totalMs)),
      ` · ${dom} ${percent(own, graph.totalMs)}`
    );
    line.append(name, track, figure);
    bars.append(line);
  }
  const legend = create("ul", undefined, "legend flame-legend");
  categories.forEach((category, index) => {
    if (![...graphs.values()].some((graph) => graph.totals[index] > 0)) return;
    const item = create("li");
    const key = create("span", undefined, `flame-key cat-${index}`);
    key.setAttribute("aria-hidden", "true");
    item.append(key, category);
    legend.append(item);
  });

  // The flame chart of one DOM, top-down: callers above callees, width = total time.
  const tabs = create("div", undefined, "flame-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Flamegraph of");
  for (const dom of available) {
    const tab = create("button", dom, `flame-tab side-${dom}`);
    tab.type = "button";
    tab.setAttribute("aria-pressed", String(dom === state.dom));
    tab.addEventListener("click", () => {
      state.dom = dom;
      state.focus = [];
      draw(box, data, state, create);
    });
    tabs.append(tab);
  }
  const graph = graphs.get(state.dom);
  let focus = graph.root;
  for (const index of state.focus ?? []) {
    const next = focus.children[index];
    if (!next) break;
    focus = next;
  }
  const crumbs = create("p", undefined, "flame-crumbs");
  if (focus !== graph.root) {
    const reset = create("button", "Reset zoom", "flame-reset");
    reset.type = "button";
    reset.addEventListener("click", () => {
      state.focus = [];
      draw(box, data, state, create);
    });
    crumbs.append(
      reset,
      ` Zoomed to ${focus.name.split("\t")[0]}: ${seconds(focus.total)}, ${percent(focus.total, graph.root.total)} of all`
    );
  } else crumbs.append("Click a frame to zoom in; hover for its time.");

  const chart = create("div", undefined, "flame-chart");
  const cells = layout(focus);
  const depth = Math.max(...cells.map((cell) => cell.depth)) + 1;
  const plot = create("div", undefined, "flame-plot");
  plot.style.height = `calc(${depth} * var(--flame-row))`;
  for (const { node, depth: row, x, width, context } of cells) {
    const cell = create(
      "button",
      undefined,
      `flame-cell cat-${node.category}${context ? " context" : ""}`
    );
    cell.type = "button";
    cell.style.left = `${x * 100}%`;
    cell.style.width = `${width * 100}%`;
    cell.style.top = `calc(${row} * var(--flame-row))`;
    const [last, where] = node.name.split("\t");
    const fn = node.chain ? `${node.chain.length} frames … ${last}` : last;
    const folded = node.chain
      ? `\n${node.chain.map((name) => `  ${name.split("\t")[0]}`).join("\n")}`
      : "";
    cell.title = `${fn}${where ? `\n${where}` : ""}${folded}\n${seconds(node.total)} total (${percent(node.total, graph.root.total)} of all) · ${seconds(node.self)} self · ${categories[node.category]}`;
    if (width >= 0.03) cell.append(create("span", fn));
    else cell.classList.add("narrow");
    cell.addEventListener("click", () => {
      const indexes = [];
      for (let current = node; current.parent; current = current.parent)
        indexes.unshift(current.parent.children.indexOf(current));
      state.focus = indexes;
      draw(box, data, state, create);
    });
    plot.append(cell);
  }
  chart.append(plot);
  const share = graph.share ? `${+(graph.share * 100).toFixed(2)}%` : "a small share";
  const note = create(
    "p",
    `The profiler slows everything down, so these times run above the timed results; use the shares, not the totals. Frames under ${share} of the time are folded into “(smaller frames)”; a library called by a DOM counts as that DOM.`,
    "flame-note"
  );
  box.replaceChildren(heading, lead, bars, legend, tabs, crumbs, chart, note);
}
