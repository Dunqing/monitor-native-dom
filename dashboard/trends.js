// Day-to-day change: native-dom's ratio against the references it ran beside, run to run.
// Each run lands on a different GitHub runner, so raw seconds move with the machine; the ratio
// against happy-dom or jsdom on the same runner largely cancels that out.
const actions = "https://github.com/Dunqing/monitor-native-dom/actions/workflows/benchmark.yml";
const nativeRepo = "https://github.com/Dunqing/native-dom";
/** Changes smaller than this never count, whatever the noise estimate says. */
export const floor = Math.log(1.05);
export const metrics = [
  ["wallMs", "Wall time"],
  ["peakPssMB", "Peak memory"]
];
/** How a change reads: native-dom got slower or used more memory, or the reverse. */
export const changeWords = {
  wallMs: { slower: "slower", faster: "faster" },
  peakPssMB: { slower: "more memory", faster: "less memory" }
};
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
  main: "Project pool",
  realm: "realmPool vs project pool",
  "realm-matched": "realmPool vs isolation off",
  noisolate: "Isolation off",
  browser: "Browser · project pool",
  "browser-realm": "Browser · realmPool vs project pool"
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

/** The selected run and the full runs before it, newest first, up to `limit`. */
export function trendRuns(runs, run, limit = 14) {
  return [run, ...runs.filter((other) => other.full && other.number < run.number)]
    .sort((a, b) => b.number - a.number)
    .slice(0, limit);
}

const noiseOf = (row, metric) => row?.noise?.[metric] ?? row?.history?.[metric];

/** Why two rows of the same project and reference can't be compared across runs, if they can't. */
export function incomparable(before, after) {
  if (!before || !after) return "missing";
  if (!before.history?.key || !after.history?.key) return "not comparable";
  const versions = [before.other?.domVersion, after.other?.domVersion];
  if (versions[0] && versions[1] && versions[0] !== versions[1])
    return `${after.reference} ${versions[0]} → ${versions[1]}`;
  if (before.history.key !== after.history.key) return "setup changed";
}

/**
 * How native-dom's ratio against one reference moved between two runs: `change` is the log of
 * the ratio's change (negative: native-dom lost ground), `threshold` the larger run's A/A noise,
 * at least 5%.
 */
export function referenceChange(before, after, metric) {
  const reason = incomparable(before, after);
  const [from, to] = [ratioOf(before, metric), ratioOf(after, metric)];
  if (reason || !from || !to) return { reason: reason ?? "not comparable" };
  const noise = [noiseOf(before, metric), noiseOf(after, metric)].filter(Number.isFinite);
  const threshold = Math.max(floor, ...noise);
  return { from, to, change: Math.log(to / from), threshold };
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

/** Every project's change since the previous full run, for wall time and peak memory. */
export function runChanges(run, previous, kind) {
  const leads = kind === "browser" ? ["browser", "browser-realm"] : ["main", "realm"];
  const projects = [
    ...new Set(
      run.rows
        .filter((row) => leads.some((group) => viewOf(kind, group)(row)))
        .map((row) => row.project)
    )
  ].sort();
  return projects.map((project) => {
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

/**
 * One reference's ratio over runs, oldest first, with a break wherever runs can't compare. It
 * follows the comparison the newest run leads with for the project.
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
      previous = undefined;
      continue;
    }
    const reason = previous ? incomparable(previous, row) : undefined;
    points.push({ run, ratio, breakBefore: Boolean(reason && reason !== "missing"), reason });
    previous = row;
  }
  return points;
}

const percentText = (change) => {
  const value = (Math.exp(change) - 1) * 100;
  return `${value > 0 ? "+" : ""}${value.toFixed(Math.abs(value) < 10 ? 1 : 0)}%`;
};
const ratioText = (ratio) => `${ratio.toFixed(2)}×`;

/**
 * A small line of one project's ratio over runs: one line per reference on a log scale, 1× as a
 * dashed baseline, a gap where a run had no comparable value, and a tick where setup changed.
 */
export function sparkline(document, lines, { width = 132, height = 30 } = {}) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("class", "spark");
  // The cell's title carries the values.
  svg.setAttribute("aria-hidden", "true");
  // Each line relative to its own usual (median) level, so a 10% move reads the same whatever
  // the ratio; the dashed line is that usual level.
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  lines = lines.map(({ reference, points }) => {
    const usual = median(points.filter((p) => p.ratio).map((p) => p.ratio));
    return {
      reference,
      points: points.map((p) => (p.ratio ? { ...p, ratio: p.ratio / usual } : p))
    };
  });
  const values = lines.flatMap(({ points }) => points.filter((p) => p.ratio).map((p) => p.ratio));
  const count = Math.max(...lines.map(({ points }) => points.length), 1);
  if (!values.length) return svg;
  const logs = values.map(Math.log).concat(0);
  let [low, high] = [Math.min(...logs), Math.max(...logs)];
  // Keep small wobbles small: the height covers at least ±15%.
  const span = Math.max(high - low, Math.log(1.32));
  const middle = (high + low) / 2;
  [low, high] = [middle - span / 2, middle + span / 2];
  const pad = 3;
  const x = (index) =>
    count === 1 ? width - pad : pad + (index / (count - 1)) * (width - 2 * pad);
  const y = (ratio) => pad + ((high - Math.log(ratio)) / (high - low)) * (height - 2 * pad);
  const add = (tag, attributes) => {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    svg.append(node);
    return node;
  };
  add("line", { x1: 0, x2: width, y1: y(1), y2: y(1), class: "spark-base" });
  for (const { reference, points } of lines) {
    let path = "";
    let pen = false;
    points.forEach((point, index) => {
      if (!point.ratio) {
        pen = false;
        return;
      }
      if (point.breakBefore) {
        add("line", { x1: x(index), x2: x(index), y1: 1, y2: height - 1, class: "spark-break" });
        pen = false;
      }
      path += `${pen ? "L" : "M"}${x(index).toFixed(1)} ${y(point.ratio).toFixed(1)}`;
      pen = true;
    });
    if (path) add("path", { d: path, class: `spark-line side-${reference}` });
    const last = points.at(-1);
    if (last?.ratio)
      add("circle", {
        cx: x(points.length - 1),
        cy: y(last.ratio),
        r: 2.4,
        class: `spark-dot side-${reference}`
      });
  }
  return svg;
}

/** The hover text of a sparkline: each run's ratio per reference. */
export function sparkTitle(lines, metricLabel) {
  const rows = lines[0]?.points.map((point, index) => {
    const values = lines
      .map(({ reference, points }) =>
        points[index].ratio ? `${reference} ${ratioText(points[index].ratio)}` : undefined
      )
      .filter(Boolean);
    const note = lines.map(({ points }) => points[index].reason).find((r) => r && r !== "missing");
    return `#${point.run.number} ${point.run.nativeCommit.slice(0, 7)}: ${values.join(", ") || "–"}${note ? ` (${note})` : ""}`;
  });
  return `${metricLabel} ratio (reference ÷ native-dom), oldest first; the line is drawn against its usual level:\n${(rows ?? []).join("\n")}`;
}

/** The command that confirms a change on one runner: base and head on the same machine. */
export function pairedCommand(project, base, head) {
  return `gh workflow run benchmark.yml -R Dunqing/monitor-native-dom --ref main -f ref=${head} -f baseline=${base} -f suites=suite:${project}`;
}

/**
 * Renders the "Since the previous nightly" section. `create(tag, text, className)` and
 * `link(text, href)` come from the dashboard.
 */
export function renderChanges(section, { run, runs, create, link, swatch, document }) {
  const body = section.querySelector(".changes-body");
  const [previous] = trendRuns(runs, run).slice(1);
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
          `${nativeRepo}/compare/${encodeURIComponent(previous.nativeCommit)}...${encodeURIComponent(run.nativeCommit)}`
        )
      ];
  const lead = [
    `Wall time since full run #${previous.number} (`,
    ...range,
    "): ",
    create("strong", `${count("slower")} slower`, count("slower") ? "is-loss" : ""),
    ", ",
    create("strong", `${count("faster")} faster`, count("faster") ? "is-win" : ""),
    `, ${count("same")} within noise, ${count("nc")} not comparable.`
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
  if (sameCommit) lead.push(" Same native-dom build, so any change is runner noise.");
  heading.replaceChildren(...lead);

  if (!flagged.length) {
    body.replaceChildren(
      create(
        "p",
        count("nc") === all.length
          ? "Nothing to compare: the previous run measured differently (other sides, rounds, runner CPU or project revision), so its numbers would not line up."
          : "No project moved beyond its noise.",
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
    head.append(create("th", title));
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
    verdict.title = `Largest move in the ${label.toLowerCase()} ratio. Every comparable reference moved the same way, beyond noise and at least 5%.`;
    tr.append(verdict);
    const ratios = create("td", undefined, "change-ratios");
    for (const entry of result.changes) {
      const line = create("div");
      line.append(swatch(entry.reference), `${entry.reference} `);
      if (entry.change === undefined) line.append(create("span", entry.reason, "secondary"));
      else {
        line.append(`${ratioText(entry.from)} → ${ratioText(entry.to)} `);
        line.append(
          create(
            "span",
            `(${percentText(entry.change)}, noise ±${percentText(entry.threshold).slice(1)})`,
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
    trend.append(sparkline(document, lines));
    trend.title = sparkTitle(lines, label);
    tr.append(trend);
    const confirm = create("td", undefined, "change-confirm");
    if (kind === "browser" || metric !== "wallMs")
      confirm.append(
        create(
          "span",
          kind === "browser" ? "Not available for browser projects" : "Wall time only",
          "secondary"
        )
      );
    else if (sameCommit) confirm.append(create("span", "Same build", "secondary"));
    else {
      const command = pairedCommand(project, previous.nativeCommit, run.nativeCommit);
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
    tr.append(confirm);
    tbody.append(tr);
  }
  table.append(tbody);
  const scroller = create("div", undefined, "scroller");
  scroller.append(table);
  body.replaceChildren(
    scroller,
    create(
      "p",
      "Flagged only when every comparable reference moved the same way, beyond A/A noise and at least 5%. Confirm with a paired run: both native-dom builds on one machine, on the project pool.",
      "changes-note"
    )
  );
}
