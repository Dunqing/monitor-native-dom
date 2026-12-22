// Day-to-day change: native-dom's ratio against the references it ran beside, run to run.
// Each run lands on a different GitHub runner, so raw seconds move with the machine; the ratio
// against happy-dom or jsdom on the same runner largely cancels that out.
const actions = "https://github.com/Dunqing/monitor-native-dom/actions/workflows/benchmark.yml";
const nativeRepo = "https://github.com/Dunqing/native-dom";
/** Changes smaller than this never count, whatever the noise estimate says. */
export const floor = Math.log(1.05);
/**
 * The same for a wall-time ratio between different machines. In the runs of December 2026, a
 * different CPU moved it by up to 4.9% in 9 of 10 pairs, and two runs of one native-dom build had
 * five false alarms at 5% and none at 10%.
 */
export const machineFloor = Math.log(1.1);
export const metrics = [
  ["wallMs", "Wall time"],
  ["peakPssMB", "Peak memory"]
];
/** How a change reads: native-dom got slower or used more memory, or the reverse. */
export const changeWords = {
  wallMs: { slower: "slower", faster: "faster" },
  peakPssMB: { slower: "more memory", faster: "less memory" }
};
/** Every time on the page is in the reader's own time zone, which the page header names. */
export const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});
const positive = (value) => Number.isFinite(value) && value > 0;

/**
 * The comparison a project's trend follows: the project pool, the DOM comparison every project
 * has (Jest suites have no realmPool, and the isolation-off baseline is opt-in), and the first
 * column group of its table. A project without project-pool rows follows realmPool end-to-end.
 */
export function leadGroup(rows, kind, project) {
  const has = (inView) => rows.some((row) => inView(row) && row.project === project);
  if (kind === "browser") return has(viewOf(kind, "browser")) ? "browser" : "browser-realm";
  return has(viewOf(kind, "main")) ? "main" : "realm";
}

/** How the changes table names the comparison a project follows. */
export const poolNames = {
  main: "Same test pool",
  realm: "native-dom's default pool",
  "realm-matched": "realmPool vs isolation off",
  noisolate: "Isolation off",
  browser: "Browser · same test pool",
  "browser-realm": "Browser · native-dom's default pool"
};

/** Rows of one comparison group. */
export const viewOf = (kind, group = kind === "browser" ? "browser" : "main") =>
  group === "browser"
    ? (row) => row.group === "browser" && row.pool !== "realmPool"
    : group === "browser-realm"
      ? (row) => row.group === "browser" && row.pool === "realmPool"
      : (row) => row.group === group;

export function ratioOf(row, metric) {
  if (!row || row.reasons?.length) return;
  const ratio = row.other?.[metric] / row.native?.[metric];
  return positive(ratio) ? ratio : undefined;
}

/** A finished run without a single result: native-dom's build failed, for example. */
export const isEmpty = (run) =>
  !run.inProgress && run.projects?.length > 0 && !run.projects.some(({ reported }) => reported);

/** The selected run and the full runs with results before it, newest first, up to `limit`. */
export function trendRuns(runs, run, limit = 14) {
  return [
    run,
    ...runs.filter((other) => other.full && other.number < run.number && !isEmpty(other))
  ]
    .sort((a, b) => b.number - a.number)
    .slice(0, limit);
}

const noiseOf = (row, metric) => row?.noise?.[metric] ?? row?.history?.[metric];

/** Whether two rows differ at most in the machine they ran on, and do differ in it. */
const onOtherMachine = (before, after) =>
  before.history.key !== after.history.key &&
  Boolean(before.history.ratioKey) &&
  before.history.ratioKey === after.history.ratioKey;

/**
 * Why two rows of the same project and reference can't be compared across runs, if they can't.
 * Only the wall-time ratio compares across machines: the memory ratio moves too much with them.
 */
export function incomparable(before, after, metric) {
  if (!before || !after) return "missing";
  if (!before.history?.key || !after.history?.key) return "not comparable";
  const versions = [before.other?.domVersion, after.other?.domVersion];
  if (versions[0] && versions[1] && versions[0] !== versions[1])
    return `${referenceLabel(after.reference)} ${versions[0]} → ${versions[1]}`;
  if (before.history.key === after.history.key) return;
  if (!onOtherMachine(before, after)) return "setup changed";
  if (metric !== "wallMs") return "different machine";
}

/**
 * Whether an `incomparable` reason means the test setup or the reference's version changed, so a
 * trend's level may move for that alone. Another machine is routine and moves it little.
 */
const isSetupChange = (reason) =>
  Boolean(reason) && !["missing", "not comparable", "different machine"].includes(reason);

/**
 * Whether the setup changed and the ratio moved with it, by at least 10% and more than either
 * run's A/A noise. Most setup changes leave the ratio where it was, so a trend marks only these.
 */
function isSetupStep(before, after, metric) {
  if (!isSetupChange(incomparable(before, after, metric))) return false;
  const noise = [noiseOf(before, metric), noiseOf(after, metric)].filter(Number.isFinite);
  const change = Math.log(ratioOf(after, metric) / ratioOf(before, metric));
  return Math.abs(change) >= Math.max(machineFloor, ...noise);
}

/**
 * How native-dom's ratio against one reference moved between two runs: `change` is the log of
 * the ratio's change (negative: native-dom lost ground), `threshold` the larger run's A/A noise,
 * at least 5%, or 10% between different machines.
 */
export function referenceChange(before, after, metric) {
  const reason = incomparable(before, after, metric);
  const [from, to] = [ratioOf(before, metric), ratioOf(after, metric)];
  if (reason || !from || !to) return { reason: reason ?? "not comparable" };
  const noise = [noiseOf(before, metric), noiseOf(after, metric)].filter(Number.isFinite);
  const otherMachine = onOtherMachine(before, after);
  const threshold = Math.max(otherMachine ? machineFloor : floor, ...noise);
  return { from, to, change: Math.log(to / from), threshold, otherMachine };
}

/**
 * A project's verdict between two runs for one metric. It is slower (or faster) only when
 * native-dom lost (or gained) more than the noise against every comparable reference: if both
 * happy-dom and jsdom see the same move, native-dom moved, not a reference.
 */
export function projectChange(beforeRows, afterRows, metric) {
  const references = [...new Set(afterRows.map((row) => row.reference))].sort();
  const changes = references.map((reference) => ({
    reference,
    ...referenceChange(
      beforeRows.find((row) => row.reference === reference),
      afterRows.find((row) => row.reference === reference),
      metric
    )
  }));
  const compared = changes.filter((entry) => entry.change !== undefined);
  if (!compared.length) return { kind: "nc", changes };
  const beyond = (entry) => Math.abs(entry.change) > entry.threshold;
  const kind = compared.every((entry) => beyond(entry) && entry.change < 0)
    ? "slower"
    : compared.every((entry) => beyond(entry) && entry.change > 0)
      ? "faster"
      : "same";
  return { kind, changes };
}

/** The projects of a run that a trend can follow. */
function trendProjects(run, kind) {
  const leads = kind === "browser" ? ["browser", "browser-realm"] : ["main", "realm"];
  return [
    ...new Set(
      run.rows
        .filter((row) => leads.some((group) => viewOf(kind, group)(row)))
        .map((row) => row.project)
    )
  ].sort();
}

/** Every project's change since the previous full run, for wall time and peak memory. */
export function runChanges(run, previous, kind) {
  return trendProjects(run, kind).map((project) => {
    const group = leadGroup(run.rows, kind, project);
    const inView = viewOf(kind, group);
    const pick = (source) => source.rows.filter((row) => inView(row) && row.project === project);
    const after = pick(run);
    const before = previous ? pick(previous) : [];
    return {
      project,
      kind,
      group,
      metrics: Object.fromEntries(
        metrics.map(([metric]) => [metric, projectChange(before, after, metric)])
      )
    };
  });
}

/** Drift needs this many comparable runs; with fewer, chance alone often looks steady. */
export const driftRuns = 6;
/** How steadily the runs must move one way: the Mann-Kendall z score. */
const driftScore = 2;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** The Mann-Kendall z score of values in run order: above 0 when later ones tend to be higher. */
function trendScore(values) {
  const n = values.length;
  let sum = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) sum += Math.sign(values[j] - values[i]);
  const spread = Math.sqrt((n * (n - 1) * (2 * n + 5)) / 18);
  return (Math.sign(sum) * Math.max(0, Math.abs(sum) - 1)) / spread;
}

/**
 * Whether a project's wall-time ratio drifted over the runs that compare with the newest one:
 * slower (or faster) when, against every reference, the last three runs' median is at least 5%
 * below (or above) the first three's and the runs in between moved steadily that way. It finds
 * what no single step shows. On December 2026's runs in shuffled order, this flagged 0.1 to 0.2
 * projects in all; the 5% alone flagged 1 to 3.
 */
export function projectDrift(runsNewestFirst, kind, project) {
  const metric = "wallMs";
  const inView = viewOf(kind, leadGroup(runsNewestFirst[0]?.rows ?? [], kind, project));
  const rowsOf = (run) => run.rows.filter((row) => inView(row) && row.project === project);
  const references = rowsOf(runsNewestFirst[0] ?? { rows: [] })
    .filter((row) => ratioOf(row, metric))
    .map((row) => row.reference)
    .sort();
  const samples = [];
  if (references.length)
    for (const run of runsNewestFirst) {
      const rows = rowsOf(run);
      const picked = references.map((reference) => rows.find((row) => row.reference === reference));
      if (!picked.every((row) => ratioOf(row, metric))) continue;
      const newer = samples[0]?.rows;
      if (newer && picked.some((row, index) => incomparable(row, newer[index], metric))) break;
      samples.unshift({ run, rows: picked });
    }
  const count = samples.length;
  if (count < driftRuns) return { kind: "short", count };
  const changes = references.map((reference, index) => {
    const ratios = samples.map(({ rows }) => ratioOf(rows[index], metric));
    const [from, to] = [median(ratios.slice(0, 3)), median(ratios.slice(-3))];
    return { reference, from, to, change: Math.log(to / from), score: trendScore(ratios) };
  });
  const moved = (sign) =>
    changes.every(({ change, score }) => sign * change >= floor && sign * score >= driftScore);
  return {
    kind: moved(-1) ? "slower" : moved(1) ? "faster" : "steady",
    count,
    first: samples[0].run,
    last: samples.at(-1).run,
    changes
  };
}

/**
 * One reference's ratio over runs, oldest first. A run without a comparable value is a gap; a
 * `reason` says why a value can't be compared with the last one before it, and `setupStep`
 * whether it moved as the setup changed. It follows the comparison the newest run leads with for
 * the project.
 */
export function series(runsNewestFirst, kind, project, reference, metric) {
  const inView = viewOf(kind, leadGroup(runsNewestFirst[0]?.rows ?? [], kind, project));
  const points = [];
  let previous;
  for (const run of [...runsNewestFirst].reverse()) {
    const row = run.rows.find(
      (candidate) =>
        inView(candidate) && candidate.project === project && candidate.reference === reference
    );
    const ratio = ratioOf(row, metric);
    if (!ratio) {
      points.push({ run, gap: true });
      continue;
    }
    points.push({
      run,
      ratio,
      tie: row.tie?.[metric] ?? Math.abs(Math.log(ratio)) < Math.log(evenBand),
      reason: previous && incomparable(previous, row, metric),
      setupStep: Boolean(previous) && isSetupStep(previous, row, metric)
    });
    previous = row;
  }
  return points;
}

export const percentText = (change) => {
  const value = (Math.exp(change) - 1) * 100;
  return `${value > 0 ? "+" : ""}${value.toFixed(Math.abs(value) < 10 ? 1 : 0)}%`;
};
/** Ratios closer to 1× than this are even, for metrics without an A/A noise band. */
export const evenBand = 1.05;
/**
 * A ratio as the tables show it: "▲ 1.52×" where native-dom is ahead, "▼ 1.31×" where it is
 * behind, "≈" where the run called it a tie.
 */
export const ratioText = (ratio, tie) => {
  const size = Math.max(ratio, 1 / ratio).toFixed(2);
  return `${tie || size === "1.00" ? "≈" : ratio > 1 ? "▲" : "▼"} ${size}×`;
};
export const referenceLabel = (reference) => (reference === "chromium" ? "Chromium" : reference);

/**
 * A small line of one project's ratio over runs: one line per reference on a log scale, 1× as a
 * dashed baseline, and a dot per value. The line runs straight past runs without a comparable
 * value, and across setup changes, which the tooltip names; the dot is hollow where the ratio
 * moved with one. `mark(index)` highlights one run and `indexAt(fraction)` finds the run nearest a
 * place across the width.
 */
export function sparkline(document, lines, { width = 240, height = 52 } = {}) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("class", "spark");
  // The chart's value text carries the values.
  svg.setAttribute("aria-hidden", "true");
  // Each line relative to its own usual (median) level, so a 10% move reads the same whatever
  // the ratio; the dashed line is that usual level.
  lines = lines.map(({ reference, points }) => {
    const usual = median(points.filter((p) => p.ratio).map((p) => p.ratio));
    return {
      reference,
      points: points.map((p) => (p.ratio ? { ...p, ratio: p.ratio / usual } : p))
    };
  });
  const values = lines.flatMap(({ points }) => points.filter((p) => p.ratio).map((p) => p.ratio));
  const count = Math.max(...lines.map(({ points }) => points.length), 1);
  if (!values.length) return { svg, count, mark() {}, indexAt: () => 0 };
  const logs = values.map(Math.log).concat(0);
  let [low, high] = [Math.min(...logs), Math.max(...logs)];
  // Keep small wobbles small: the height covers at least ±10%.
  const span = Math.max(high - low, Math.log(1.21));
  const middle = (high + low) / 2;
  [low, high] = [middle - span / 2, middle + span / 2];
  const pad = 5;
  const x = (index) =>
    count === 1 ? width - pad : pad + (index / (count - 1)) * (width - 2 * pad);
  const y = (ratio) => pad + ((high - Math.log(ratio)) / (high - low)) * (height - 2 * pad);
  const add = (tag, attributes, parent = svg) => {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    parent.append(node);
    return node;
  };
  add("line", { x1: 0, x2: width, y1: y(1), y2: y(1), class: "spark-base" });
  for (const { reference, points } of lines) {
    // Each value keeps its run's place, so the lines of a chart stay aligned.
    const drawn = points.flatMap(({ ratio, setupStep }, index) =>
      ratio ? [[x(index), y(ratio), setupStep]] : []
    );
    if (!drawn.length) continue;
    const path = drawn.map(([px, py]) => `${px.toFixed(1)} ${py.toFixed(1)}`).join("L");
    add("path", { d: `M${path}`, class: `spark-line side-${reference}` });
    drawn.forEach(([cx, cy, setup], index) =>
      add("circle", {
        cx,
        cy,
        r: index === drawn.length - 1 ? 3 : setup ? 2.2 : 1.8,
        class: `spark-dot${setup ? " is-setup" : ""} side-${reference}`
      })
    );
  }
  const marker = add("g", { class: "spark-marker" });
  const mark = (index) => {
    marker.replaceChildren();
    if (index === undefined) return;
    add("line", { x1: x(index), x2: x(index), y1: 0, y2: height, class: "spark-cursor" }, marker);
    for (const { reference, points } of lines)
      if (points[index]?.ratio)
        add(
          "circle",
          {
            cx: x(index),
            cy: y(points[index].ratio),
            r: 4,
            class: `spark-dot is-marked side-${reference}`
          },
          marker
        );
  };
  const indexAt = (fraction) => {
    const place = ((fraction * width - pad) / (width - 2 * pad)) * (count - 1);
    return Math.min(count - 1, Math.max(0, Math.round(place)));
  };
  return { svg, count, mark, indexAt };
}

// The open tooltip's clean-up: one tooltip serves every chart on the page.
let closeTip;
/** Closes the trend tooltip, e.g. before its chart is replaced. */
export function hideTrendTip() {
  closeTip?.();
  closeTip = undefined;
}

/** GitHub's comparison of two native-dom commits. */
export const compareUrl = (base, head) =>
  `${nativeRepo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`;

/**
 * The native-dom changes behind one run of a trend: since the last run before it with a value, or
 * the run's own commit when there is none or it measured the same build.
 */
export function runCommits(lines, index) {
  const [{ points }] = lines;
  const head = points[index].run.nativeCommit;
  let before = index - 1;
  while (before >= 0 && !lines.some((line) => line.points[before].ratio)) before--;
  const base = points[before]?.run.nativeCommit;
  const short = head.slice(0, 7);
  return base && base !== head
    ? { text: `${base.slice(0, 7)} → ${short}`, href: compareUrl(base, head) }
    : {
        text: `${short}${base ? " (same build)" : ""}`,
        href: `${nativeRepo}/commit/${encodeURIComponent(head)}`
      };
}

/** One run's values, as the tooltip shows them. */
function tipContent(create, lines, label, index) {
  const { run } = lines[0].points[index];
  const date = run.publishedAt ? ` · ${shortDate.format(new Date(run.publishedAt))}` : "";
  const nodes = [
    create("div", `Run #${run.number}${date}`, "trend-tip-head"),
    create("div", label, "trend-tip-note")
  ];
  for (const { reference, points } of lines) {
    const { ratio, tie } = points[index];
    const line = create("div", undefined, `trend-tip-row side-${reference}`);
    line.append(
      create("span", undefined, "trend-tip-key"),
      create("strong", ratio ? ratioText(ratio, tie) : "–"),
      create(
        "span",
        ratio
          ? `vs ${referenceLabel(reference)}`
          : `no comparable ${referenceLabel(reference)} result`
      )
    );
    nodes.push(line);
  }
  const reasons = new Set(lines.map(({ points }) => points[index].reason).filter(Boolean));
  for (const reason of reasons)
    nodes.push(create("div", `Since the last result: ${reason}`, "trend-tip-note"));
  const { text, href } = runCommits(lines, index);
  const commits = create("div", "native-dom ", "trend-tip-note");
  const anchor = Object.assign(create("a", text), { href, target: "_blank", rel: "noopener" });
  // The tooltip is hidden from assistive technology; the chart opens the same page on Enter.
  anchor.tabIndex = -1;
  commits.append(anchor, create("span", " · click to open", "trend-tip-hint"));
  nodes.push(commits);
  return nodes;
}

/**
 * A sparkline whose tooltip shows the run nearest the pointer; a click opens that run's commits
 * on GitHub. With keyboard focus, the arrow keys, Home and End step through the runs and Enter
 * opens. A tap only shows the tooltip, whose link can then be tapped. To assistive technology it
 * is a slider over the runs, whose value is the run in words.
 */
export function trendChart(document, lines, label, create, project) {
  const chart = create("div", undefined, "trend-chart");
  const { svg, count, mark, indexAt } = sparkline(document, lines);
  chart.append(svg);
  const name = `${project ? `${project}, ` : ""}${label.toLowerCase()} trend`;
  if (!lines.some(({ points }) => points.some(({ ratio }) => ratio))) {
    chart.setAttribute("role", "img");
    chart.setAttribute("aria-label", `${name}: no comparable results`);
    return chart;
  }
  chart.setAttribute("role", "slider");
  chart.setAttribute("aria-label", name);
  chart.setAttribute("aria-valuemin", "1");
  chart.setAttribute("aria-valuemax", String(count));
  const announce = (index) => {
    chart.setAttribute("aria-valuenow", String(index + 1));
    chart.setAttribute("aria-valuetext", runText(lines, index));
  };
  announce(count - 1);
  chart.tabIndex = 0;
  chart.setAttribute(
    "aria-description",
    "Arrow keys step through the runs; Enter opens the run's native-dom commits on GitHub."
  );
  const view = document.defaultView;
  let shown;
  let touch = false;
  const open = () => {
    if (shown !== undefined) view.open(runCommits(lines, shown).href, "_blank", "noopener");
  };
  const show = (index) => {
    if (index === shown) return;
    hideTrendTip();
    shown = index;
    announce(index);
    mark(index);
    const tip = create("div", undefined, `trend-tip${touch ? " is-touch" : ""}`);
    // Keep the focus on the chart: losing it would close the tooltip before its link is followed.
    tip.addEventListener("mousedown", (event) => event.preventDefault());
    tip.setAttribute("aria-hidden", "true");
    tip.append(...tipContent(create, lines, label, index));
    document.body.append(tip);
    // Above the run, or below where there is no room, and always inside the window.
    const box = svg.getBoundingClientRect();
    const cursor = svg.querySelector(".spark-cursor").getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const right = document.documentElement.clientWidth - width - 8;
    tip.style.left = `${Math.max(8, Math.min(right, cursor.left - width / 2))}px`;
    tip.style.top = `${box.top - height - 8 >= 8 ? box.top - height - 8 : box.bottom + 8}px`;
    const outside = (event) => {
      if (!chart.contains(event.target) && !tip.contains(event.target)) hideTrendTip();
    };
    // The tooltip is fixed in the window, so scrolling would leave it behind.
    view.addEventListener("scroll", hideTrendTip, true);
    view.addEventListener("pointerdown", outside, true);
    closeTip = () => {
      view.removeEventListener("scroll", hideTrendTip, true);
      view.removeEventListener("pointerdown", outside, true);
      tip.remove();
      mark();
      // The next arrow key starts again from the newest run.
      announce(count - 1);
      shown = undefined;
    };
  };
  const point = (event) => {
    const wasTouch = touch;
    touch = event.pointerType === "touch";
    // Another kind of pointer needs the tooltip's other form.
    if (touch !== wasTouch) hideTrendTip();
    const { left, width } = svg.getBoundingClientRect();
    show(indexAt((event.clientX - left) / width));
  };
  chart.addEventListener("pointermove", point);
  chart.addEventListener("pointerdown", point);
  // A finger leaves as soon as it lifts; its tooltip stays until a tap elsewhere or a scroll.
  chart.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") hideTrendTip();
  });
  chart.addEventListener("click", () => {
    if (!touch) open();
  });
  chart.addEventListener("focus", () => {
    if (chart.matches(":focus-visible")) show(count - 1);
  });
  chart.addEventListener("blur", hideTrendTip);
  chart.addEventListener("keydown", (event) => {
    const from = shown ?? count - 1;
    const to = {
      ArrowLeft: from - 1,
      ArrowDown: from - 1,
      ArrowRight: from + 1,
      ArrowUp: from + 1,
      Home: 0,
      End: count - 1
    }[event.key];
    if (event.key === "Escape") hideTrendTip();
    if (event.key === "Enter") open();
    if (to === undefined) return;
    event.preventDefault();
    show(Math.min(count - 1, Math.max(0, to)));
  });
  return chart;
}

/** One run of a trend in words, for a screen reader: what the tooltip shows. */
export function runText(lines, index) {
  const { run } = lines[0].points[index];
  const values = lines.map(({ reference, points }) => {
    const { ratio, tie } = points[index];
    const name = referenceLabel(reference);
    if (!ratio) return `no comparable ${name} result`;
    const size = Math.max(ratio, 1 / ratio).toFixed(2);
    const place = tie || size === "1.00" ? "even with" : ratio > 1 ? "ahead of" : "behind";
    return `native-dom ${size}× ${place} ${name}`;
  });
  const reasons = new Set(lines.map(({ points }) => points[index].reason).filter(Boolean));
  const date = run.publishedAt ? `, ${shortDate.format(new Date(run.publishedAt))}` : "";
  return [
    `Run #${run.number}${date}: ${values.join(", ")}`,
    ...[...reasons].map((reason) => `since the last result: ${reason}`)
  ].join("; ");
}

/** The command that confirms a change on one runner: base and head on the same machine. */
export function pairedCommand(project, base, head) {
  return `gh workflow run benchmark.yml -R Dunqing/monitor-native-dom --ref main -f ref=${head} -f baseline=${base} -f suites=suite:${project}`;
}

/** Whether a suite runs in parts, which a paired run can't measure. */
export const isSplit = (run, project) =>
  run.rows.some((row) => row.project === project && row.group !== "browser" && row.parts > 1);

/** The last cell of a flagged row: how to confirm the change on one machine, where possible. */
function confirmCell(create, link, { project, kind, metric, base, head, split }) {
  const confirm = create("td", undefined, "change-confirm");
  const note = (text) => confirm.append(create("span", text, "secondary"));
  if (kind === "browser") note("Not available for browser projects");
  else if (split) note("Not available for suites run in parts");
  else if (metric !== "wallMs") note("Wall time only");
  else if (base === head) note("Same build");
  else {
    const command = pairedCommand(project, base, head);
    const copy = create("button", "Copy command", "copy");
    copy.type = "button";
    copy.title = command;
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(command);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Copy failed (hover for it)";
      }
    });
    confirm.append(copy, " or ", link("run in Actions", actions));
  }
  return confirm;
}

/**
 * Renders the "Slow drift" section: projects whose wall-time ratio moved steadily over the recent
 * runs, which run-to-run comparison misses when each step stays within its noise.
 */
export function renderDrift(section, { run, runs, create, link, swatch, document }) {
  const history = trendRuns(runs, run);
  const all = ["suite", "browser"].flatMap((kind) =>
    trendProjects(run, kind).map((project) => ({
      project,
      kind,
      group: leadGroup(run.rows, kind, project),
      drift: projectDrift(history, kind, project)
    }))
  );
  const checked = all.filter(({ drift }) => drift.kind !== "short");
  const lead = section.querySelector(".changes-lead");
  const body = section.querySelector(".drift-body");
  if (!checked.length) {
    const most = Math.max(0, ...all.map(({ drift }) => drift.count));
    lead.replaceChildren(
      `Needs ${driftRuns} comparable runs of a project; the most so far is ${most}.`
    );
    body.replaceChildren();
    return;
  }
  const size = ({ drift }) => Math.max(...drift.changes.map(({ change }) => Math.abs(change)));
  const flagged = checked
    .filter(({ drift }) => drift.kind !== "steady")
    .sort(
      (a, b) =>
        (a.drift.kind === "slower" ? 0 : 1) - (b.drift.kind === "slower" ? 0 : 1) ||
        size(b) - size(a)
    );
  const count = (kind) => flagged.filter(({ drift }) => drift.kind === kind).length;
  const short = all.length - checked.length;
  lead.replaceChildren(
    `Wall time over ${history.length} runs: `,
    create("strong", `${count("slower")} slower`, count("slower") ? "is-loss" : ""),
    ", ",
    create("strong", `${count("faster")} faster`, count("faster") ? "is-win" : ""),
    `, ${checked.length - flagged.length} steady${short ? `, ${short} with too few runs` : ""}.`
  );
  if (!flagged.length) {
    body.replaceChildren();
    return;
  }
  const table = create("table", undefined, "changes");
  const head = create("tr");
  for (const title of ["Project", "Drift", "Ratio, first 3 → last 3 runs", "Trend", "Confirm"])
    head.append(create("th", title, title === "Confirm" ? "change-confirm" : undefined));
  table.append(create("thead"));
  table.tHead.append(head);
  const tbody = create("tbody");
  for (const { project, kind, group, drift } of flagged) {
    const tr = create("tr", undefined, `change-${drift.kind}`);
    const name = create("th", project);
    name.scope = "row";
    name.append(create("span", `${poolNames[group]} · Wall time`, "secondary"));
    const worst = drift.changes.reduce((a, b) => (Math.abs(b.change) > Math.abs(a.change) ? b : a));
    const verdict = create("td");
    verdict.append(
      create(
        "span",
        `${drift.kind === "slower" ? "▼" : "▲"} ${percentText(worst.change).replace(/^[+-]/, "")}`,
        `chip-key change-chip is-${drift.kind === "slower" ? "loss" : "win"}`
      ),
      create("span", drift.kind, "secondary")
    );
    const ratios = create("td", undefined, "change-ratios");
    for (const { reference, from, to, change } of drift.changes) {
      const line = create("div");
      line.append(
        swatch(reference),
        `${referenceLabel(reference)} ${ratioText(from)} → ${ratioText(to)} `,
        create("span", `(${percentText(change)})`, "secondary")
      );
      ratios.append(line);
    }
    ratios.append(
      create(
        "span",
        `${drift.count} runs, #${drift.first.number} to #${drift.last.number}`,
        "secondary"
      )
    );
    const trend = create("td");
    const lines = drift.changes.map(({ reference }) => ({
      reference,
      points: series(history, kind, project, reference, "wallMs")
    }));
    trend.append(trendChart(document, lines, "Wall time", create, project));
    tr.append(
      name,
      verdict,
      ratios,
      trend,
      confirmCell(create, link, {
        project,
        kind,
        metric: "wallMs",
        base: drift.first.nativeCommit,
        head: drift.last.nativeCommit,
        split: isSplit(run, project)
      })
    );
    tbody.append(tr);
  }
  table.append(tbody);
  const scroller = create("div", undefined, "scroller boxed");
  scroller.append(table);
  body.replaceChildren(scroller);
}

/**
 * Renders the "Since the previous run" section. `create(tag, text, className)` and
 * `link(text, href)` come from the dashboard.
 */
export function renderChanges(section, { run, runs, create, link, swatch, document }) {
  hideTrendTip();
  const body = section.querySelector(".changes-body");
  // A cancelled run has only some of its projects, so it is no run to compare with.
  const previous = trendRuns(runs, run)
    .slice(1)
    .find((other) => !other.inProgress);
  const heading = section.querySelector(".changes-lead");
  if (!previous) {
    heading.replaceChildren("No earlier full run to compare with yet.");
    body.replaceChildren();
    return;
  }
  const all = [...runChanges(run, previous, "suite"), ...runChanges(run, previous, "browser")];
  const flagged = [];
  for (const entry of all)
    for (const [metric, label] of metrics) {
      const result = entry.metrics[metric];
      if (result.kind === "slower" || result.kind === "faster")
        flagged.push({ ...entry, metric, label, result });
    }
  const wall = all.map((entry) => entry.metrics.wallMs.kind);
  const count = (kind) => wall.filter((value) => value === kind).length;
  const sameCommit = previous.nativeCommit === run.nativeCommit;
  const range = sameCommit
    ? ["same native-dom ", create("code", run.nativeCommit.slice(0, 7))]
    : [
        "native-dom ",
        link(
          `${previous.nativeCommit.slice(0, 7)} → ${run.nativeCommit.slice(0, 7)}`,
          compareUrl(previous.nativeCommit, run.nativeCommit)
        )
      ];
  const lead = [
    `Wall time against run #${previous.number} (`,
    ...range,
    "): ",
    create("strong", `${count("slower")} slower`, count("slower") ? "is-loss" : ""),
    ", ",
    create("strong", `${count("faster")} faster`, count("faster") ? "is-win" : ""),
    `, ${count("same")} within noise${count("nc") ? `, ${count("nc")} not comparable` : ""}.`
  ];
  const memory = all.map((entry) => entry.metrics.peakPssMB.kind);
  const more = memory.filter((value) => value === "slower").length;
  const less = memory.filter((value) => value === "faster").length;
  if (more || less)
    lead.push(
      " Peak memory: ",
      create("strong", `${more} more`, more ? "is-loss" : ""),
      ", ",
      create("strong", `${less} less`, less ? "is-win" : ""),
      "."
    );
  if (sameCommit) lead.push(" Same build, so any change is noise.");
  heading.replaceChildren(...lead);

  if (!flagged.length) {
    body.replaceChildren();
    if (count("nc") === all.length)
      body.append(
        create(
          "p",
          "The previous run was set up differently, so nothing compares.",
          "changes-empty"
        )
      );
    return;
  }
  flagged.sort(
    (a, b) =>
      (a.result.kind === "slower" ? 0 : 1) - (b.result.kind === "slower" ? 0 : 1) ||
      Math.min(
        ...a.result.changes.filter((c) => c.change !== undefined).map((c) => -Math.abs(c.change))
      ) -
        Math.min(
          ...b.result.changes.filter((c) => c.change !== undefined).map((c) => -Math.abs(c.change))
        )
  );
  const table = create("table", undefined, "changes");
  const head = create("tr");
  for (const title of ["Project", "Change", "Ratio, before → now", "Trend", "Confirm"])
    head.append(create("th", title, title === "Confirm" ? "change-confirm" : undefined));
  table.append(create("thead"));
  table.tHead.append(head);
  const tbody = create("tbody");
  const history = trendRuns(runs, run);
  for (const { project, kind, group, metric, label, result } of flagged) {
    const tr = create("tr", undefined, `change-${result.kind}`);
    const name = create("th", project);
    name.scope = "row";
    name.append(create("span", `${poolNames[group]} · ${label}`, "secondary"));
    tr.append(name);
    const compared = result.changes.filter((c) => c.change !== undefined);
    const worst = compared.reduce((a, b) => (Math.abs(b.change) > Math.abs(a.change) ? b : a));
    const verdict = create("td");
    verdict.append(
      create(
        "span",
        `${result.kind === "slower" ? "▼" : "▲"} ${percentText(worst.change).replace(/^[+-]/, "")}`,
        `chip-key change-chip is-${result.kind === "slower" ? "loss" : "win"}`
      ),
      create("span", changeWords[metric][result.kind], "secondary")
    );
    verdict.title = `Largest move in the ${label.toLowerCase()} ratio. Every comparable reference moved the same way, beyond noise and at least 5% (10% between different machines).`;
    tr.append(verdict);
    const ratios = create("td", undefined, "change-ratios");
    for (const entry of result.changes) {
      const line = create("div");
      line.append(swatch(entry.reference), `${referenceLabel(entry.reference)} `);
      if (entry.change === undefined) line.append(create("span", entry.reason, "secondary"));
      else {
        line.append(`${ratioText(entry.from)} → ${ratioText(entry.to)} `);
        line.append(
          create(
            "span",
            `(${percentText(entry.change)}, threshold ±${percentText(entry.threshold).slice(1)}${entry.otherMachine ? ", different machine" : ""})`,
            "secondary"
          )
        );
      }
      ratios.append(line);
    }
    tr.append(ratios);
    const trend = create("td");
    const lines = result.changes.map(({ reference }) => ({
      reference,
      points: series(history, kind, project, reference, metric)
    }));
    trend.append(trendChart(document, lines, label, create, project));
    tr.append(trend);
    tr.append(
      confirmCell(create, link, {
        project,
        kind,
        metric,
        base: previous.nativeCommit,
        head: run.nativeCommit,
        split: isSplit(run, project)
      })
    );
    tbody.append(tr);
  }
  table.append(tbody);
  const scroller = create("div", undefined, "scroller boxed");
  scroller.append(table);
  body.replaceChildren(scroller);
}
