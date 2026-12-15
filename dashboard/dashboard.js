const repo = "https://github.com/Dunqing/monitor-native-dom";
const source =
  "https://raw.githubusercontent.com/Dunqing/monitor-native-dom/benchmark-data/results.json";
// Browser rows mix two native-dom pools against one Chromium run, so each pool gets its own view
// and every table row stays one project.
const views = {
  main: {
    group: "main",
    label: "Project pool / Jest",
    description: "Every DOM uses the project's own worker settings or Jest runner."
  },
  "realm-matched": {
    group: "realm-matched",
    label: "realmPool · matched",
    description:
      "native-dom runs on realmPool; happy-dom and jsdom run with Vitest's isolation off on the same job. This is the like-for-like realmPool comparison, though realmPool still starts each file in a fresh realm."
  },
  realm: {
    group: "realm",
    label: "realmPool · end-to-end",
    endToEnd: true,
    description:
      "native-dom runs on realmPool; happy-dom and jsdom keep the project's worker settings, so these rows include realmPool's own speedup. Not a DOM comparison."
  },
  browser: {
    group: "browser",
    label: "Browser mode · project pool",
    description: "native-dom's simulated browser on the project's pool, against real Chromium.",
    pool: (pool) => pool !== "realmPool"
  },
  "browser-realm": {
    group: "browser",
    label: "Browser mode · realmPool (end-to-end)",
    endToEnd: true,
    description:
      "native-dom's simulated browser on realmPool, against real Chromium on the project's pool, so these rows include realmPool's own speedup.",
    pool: (pool) => pool === "realmPool"
  },
  vm: {
    group: "vm",
    label: "Matched vmForks",
    description: "Every DOM uses Vitest's vmForks pool. This is an optional benchmark."
  }
};
const referenceOrder = ["happy-dom", "jsdom", "chromium"];
const referenceLabel = (reference) => (reference === "chromium" ? "Chromium" : reference);
const metricText = {
  wallMs: {
    label: "wall time",
    more: "slower",
    less: "faster",
    win: "Faster",
    description:
      "Median wall time of the timed rounds; small print shows the fastest–slowest round."
  },
  peakPssMB: {
    label: "peak memory",
    more: "more memory",
    less: "less memory",
    win: "Less memory",
    description: "Median peak proportional memory (PSS) of the whole process tree."
  },
  ownCostMs: {
    label: "DOM + setup",
    more: "more DOM time",
    less: "less DOM time",
    win: "Less DOM time",
    description: "Environment setup plus DOM CPU time. This is not total runner CPU."
  }
};
const reasonText = {
  "different tests": "sides ran different tests",
  "tests changed": "tests changed between rounds",
  "warmup failed": "tests failed",
  "failed tests/run": "tests failed",
  "missing counts": "no test counts",
  "unverified tests": "test identities not verified",
  "pool mismatch": "unexpected worker pool",
  "incomplete rounds": "incomplete rounds",
  "invalid time": "invalid time",
  "no plan": "no benchmark plan",
  "missing build": "native build not recorded",
  "missing checkout": "checkout not recorded",
  "revision changed": "revision changed between rounds",
  "different pools": "sides used different pools",
  "different revisions": "sides tested different revisions",
  "wrong build": "wrong native-dom build",
  "unexpected environment": "unexpected DOM",
  "isolation mismatch": "sides ran with different isolation",
  "DOM version changed": "DOM version changed between rounds",
  "invalid CPU profile": "invalid CPU profile"
};
// Differences under 5% are called even, as are wall times whose round ranges overlap.
export const evenBand = 1.05;
const date = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Singapore"
});
const ratioText = (number) =>
  `${number < 10 ? number.toFixed(2) : number.toLocaleString("en", { maximumSignificantDigits: 3 })}×`;
const positive = (value) => Number.isFinite(value) && value > 0;

export function ratioFor(row, metric) {
  const actual = row.native?.[metric];
  const reference = row.other?.[metric];
  if (row.reasons.length || (metric === "ownCostMs" && row.invalidProfile)) return;
  if (positive(actual) && positive(reference) && positive(reference / actual))
    return reference / actual;
}

export function historicalChange(row, metric, run, runs) {
  const current = row.native?.[metric];
  const noise = row.history?.[metric];
  if (!row.history?.key || !positive(current) || !Number.isFinite(noise)) return;
  let baseline;
  for (const previous of runs) {
    if (
      previous.number >= run.number ||
      previous.nativeCommit === run.nativeCommit ||
      (baseline && previous.number <= baseline.number)
    )
      continue;
    const match = previous.rows.find(
      (candidate) =>
        candidate.history?.key === row.history.key &&
        Number.isFinite(candidate.history[metric]) &&
        positive(candidate.native?.[metric])
    );
    if (match)
      baseline = {
        number: previous.number,
        value: match.native[metric],
        noise: match.history[metric]
      };
  }
  if (!baseline || Math.abs(Math.log(current / baseline.value)) <= Math.max(noise, baseline.noise))
    return;
  return { number: baseline.number, percent: (current / baseline.value - 1) * 100 };
}

function format(value, metric) {
  if (!Number.isFinite(value)) return "–";
  return metric === "peakPssMB" ? `${value.toFixed(0)} MB` : `${(value / 1000).toFixed(2)} s`;
}

function wallRange(measure) {
  const range = measure?.wallRangeMs;
  if (!range || range.length !== 2 || !range.every(positive)) return;
  return range;
}

function rangesOverlap(left, right) {
  return Boolean(left && right && left[0] <= right[1] && right[0] <= left[1]);
}

function describeReasons(pair, metric) {
  const reasons = pair.reasons.map((reason) => {
    const text = reasonText[reason] ?? reason;
    const [nativePassed, otherPassed] = [pair.native?.passed, pair.other?.passed];
    return reason === "different tests" &&
      Number.isFinite(nativePassed) &&
      Number.isFinite(otherPassed) &&
      nativePassed !== otherPassed
      ? `${text} (${nativePassed.toLocaleString("en")} vs ${otherPassed.toLocaleString("en")} passed)`
      : text;
  });
  if (metric === "ownCostMs" && pair.invalidProfile)
    reasons.push(reasonText["invalid CPU profile"]);
  return [...new Set(reasons)];
}

/**
 * Classifies one native-dom ↔ reference pair. `win` means native-dom used less of the metric.
 * Non-comparable pairs keep their reasons so the table can flag them rather than hide them.
 */
export function verdict(pair, metric) {
  if (!pair) return { kind: "missing" };
  const reasons = describeReasons(pair, metric);
  if (reasons.length) return { kind: "invalid", reasons };
  const ratio = ratioFor(pair, metric);
  if (ratio === undefined) return { kind: "missing" };
  const indicative = Boolean(pair.indicative);
  // Prefer the job's own A/A noise band when the feed has one for this metric.
  const tie = pair.tie?.[metric];
  if (typeof tie === "boolean") {
    return { kind: tie ? "even" : ratio > 1 ? "win" : "loss", ratio, noise: tie, indicative };
  }
  const overlap =
    metric === "wallMs" &&
    pair.rounds > 1 &&
    rangesOverlap(wallRange(pair.native), wallRange(pair.other));
  const within = Math.abs(Math.log(ratio)) < Math.log(evenBand);
  const kind = overlap || within ? "even" : ratio > 1 ? "win" : "loss";
  return { kind, ratio, overlap, indicative };
}

export function verdictText(result, reference, metric) {
  const name = referenceLabel(reference);
  const words = metricText[metric];
  switch (result.kind) {
    case "win":
      return `${name} ${ratioText(result.ratio)} ${words.more}`;
    case "loss":
      return `${name} ${ratioText(1 / result.ratio)} ${words.less}`;
    case "even":
      if (result.noise) return `Tie: within A/A noise (${ratioText(result.ratio)})`;
      return result.overlap && Math.abs(Math.log(result.ratio)) >= Math.log(evenBand)
        ? `Even: rounds overlap (${ratioText(result.ratio)})`
        : `About even (${ratioText(result.ratio)})`;
    case "invalid":
      return "Not comparable";
    default:
      return "Not measured";
  }
}

/**
 * What every side left out of a project's run, from the feed's `excluded` counts. Failures that
 * still run in place are not left out, so they are listed but not added to the total.
 */
export function excludedText(excluded) {
  if (!excluded || typeof excluded !== "object") return;
  const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const byDom = Object.entries(excluded.byDom ?? {}).map(([dom, n]) => [dom, count(n)]);
  const tests =
    count(excluded.nativeDom) + count(excluded.skipList) + byDom.reduce((sum, [, n]) => sum + n, 0);
  const files = count(excluded.excludedFiles);
  const parts = [
    count(excluded.nativeDom) && `${count(excluded.nativeDom)} native-dom fails`,
    ...byDom.filter(([, n]) => n).map(([dom, n]) => `${n} ${dom.replace(/,/g, " + ")} fails`),
    count(excluded.skipList) && `${count(excluded.skipList)} benchmark skip list`,
    files && `${files} file${files === 1 ? "" : "s"} excluded`,
    count(excluded.runInPlace) && `${count(excluded.runInPlace)} known failures run in place`
  ].filter(Boolean);
  if (!tests && !files && !parts.length) return;
  const short = [
    tests && `${tests} test${tests === 1 ? "" : "s"}`,
    files && `${files} file${files === 1 ? "" : "s"}`
  ]
    .filter(Boolean)
    .join(" + ");
  return {
    short: short ? `${short} left out on every side` : undefined,
    detail: `Left out on every side: ${parts.join(", ")}`
  };
}

const profilesPattern =
  /^https:\/\/github\.com\/Dunqing\/monitor-native-dom\/actions\/runs\/(\d+)\/artifacts\/\d+$/;

/**
 * The project's CPU-profile download, when its job uploaded one. Profiles come from the
 * project-pool comparison, so other views don't link them.
 */
export function profilesLink(run, project, viewKey) {
  if (viewKey !== "main") return;
  const kind = views[viewKey].group === "browser" ? "browser" : "suite";
  const entry = run.projects?.find(({ name, kind: k }) => name === project.project && k === kind);
  const match = profilesPattern.exec(entry?.profiles ?? "");
  return match && match[1] === String(run.id) ? entry.profiles : undefined;
}

/** A reference's version when every row in the view agrees on it, for the column header. */
export function sharedVersion(projects, reference) {
  const versions = new Set(
    projects.flatMap((project) => project.pairs[reference]?.other?.domVersion ?? [])
  );
  return versions.size === 1 ? [...versions][0] : undefined;
}

/** The raw ratio of a non-comparable pair, drawn striped in the chart but never counted. */
function ratioFromValues(pair, metric) {
  const actual = pair.native?.[metric];
  const reference = pair.other?.[metric];
  if (positive(actual) && positive(reference)) return reference / actual;
}

/** One entry per project: native-dom once, with each reference that ran beside it. */
export function projectRows(rows, viewKey) {
  const view = views[viewKey];
  if (!view) return [];
  const projects = new Map();
  for (const row of rows) {
    if (row.group !== view.group || (view.pool && !view.pool(row.pool))) continue;
    // Pairs only share a row when they share the same native-dom measurement.
    const key = JSON.stringify([row.project, row.pool, row.native ?? null]);
    let project = projects.get(key);
    if (!project) {
      project = {
        project: row.project,
        pool: row.pool,
        rounds: row.rounds,
        native: row.native,
        excluded: row.excluded,
        endToEnd: Boolean(view.endToEnd || row.endToEnd),
        pairs: {}
      };
      projects.set(key, project);
    }
    project.pairs[row.reference] ??= row;
  }
  return [...projects.values()];
}

export function referencesIn(projects) {
  const present = new Set(projects.flatMap((project) => Object.keys(project.pairs)));
  return [
    ...referenceOrder.filter((reference) => present.has(reference)),
    ...[...present].filter((reference) => !referenceOrder.includes(reference)).sort()
  ];
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.sqrt(sorted[middle - 1] * sorted[middle]);
}

/** Headline counts for one reference. Only comparable pairs count toward the totals. */
export function headline(projects, reference, metric) {
  const counts = { win: 0, loss: 0, even: 0, invalid: 0, missing: 0, indicative: 0 };
  const ratios = [];
  for (const project of projects) {
    const pair = project.pairs[reference];
    if (!pair) continue;
    const result = verdict(pair, metric);
    counts[result.kind]++;
    if (result.ratio !== undefined) ratios.push(result.ratio);
    if (result.indicative) counts.indicative++;
  }
  return {
    ...counts,
    comparable: ratios.length,
    typical: ratios.length ? median(ratios) : undefined
  };
}

export function typicalText(typical, metric) {
  const words = metricText[metric];
  if (typical === undefined) return "";
  if (Math.abs(Math.log(typical)) < Math.log(evenBand))
    return `typically about even (${ratioText(typical)})`;
  return typical > 1
    ? `typically ${ratioText(typical)} ${words.less}`
    : `typically ${ratioText(1 / typical)} ${words.more}`;
}

const tickCandidates = [
  0.1, 0.2, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20
];

/**
 * A log scale fitted to the comparable ratios, so reciprocal results sit equally far from 1×
 * while the axis spends its width on the range the data actually covers.
 */
export function ratioScale(ratios, minGap = 7) {
  const finite = ratios.filter(positive);
  const low = Math.min(1 / 1.25, ...finite) / 1.06;
  const high = Math.max(1.25, ...finite) * 1.06;
  const span = Math.log(high) - Math.log(low);
  const position = (value) =>
    Math.min(100, Math.max(0, ((Math.log(value) - Math.log(low)) / span) * 100));
  const inside = tickCandidates.filter((value) => value >= low && value <= high);
  // Keep labels at least minGap% of the plot width apart.
  const ticks = [];
  for (const value of inside) {
    if (value === 1 || ticks.every((tick) => Math.abs(position(tick) - position(value)) >= minGap))
      ticks.push(value);
  }
  return {
    low,
    high,
    position,
    ticks: ticks.filter((value) => value === 1 || Math.abs(position(value) - position(1)) >= minGap)
  };
}

// Scheduled jobs can take six hours. An interrupted workflow may never publish completion.
const isLive = (run, now = Date.now()) =>
  run.inProgress && now - Date.parse(run.updatedAt ?? run.publishedAt) < 8 * 60 * 60 * 1000;

export function orderedRuns(runs, now = Date.now()) {
  const priority = (run) => (isLive(run, now) ? 2 : run.full ? 1 : 0);
  return [...runs].sort((a, b) => priority(b) - priority(a) || b.number - a.number);
}

export function renderDashboard(root, feed) {
  const get = (selector) => root.querySelector(selector);
  const create = (tag, text, className) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const link = (text, href) => Object.assign(create("a", text), { href });
  const option = (value, text) => Object.assign(create("option", text), { value });
  const swatch = (side) => {
    const mark = create("span", undefined, `swatch side-${side}`);
    mark.setAttribute("aria-hidden", "true");
    return mark;
  };
  const runSelect = get("#run");
  const groupSelect = get("#group");
  const metrics = get(".metrics");
  const filter = get("#project");
  const thead = get("thead tr");
  const tbody = get("tbody");
  let runs = [];
  let run;
  let selectedRun;

  function update(nextFeed) {
    runs = orderedRuns(nextFeed.runs);
    if (!runs.length) {
      get("#results").hidden = true;
      get("#message").hidden = false;
      get("#message").replaceChildren(
        "No results published yet. ",
        link("Check the current run", `${repo}/actions/workflows/benchmark.yml`),
        "."
      );
      return;
    }
    runSelect.replaceChildren(
      ...runs.map((run) =>
        option(
          String(run.id),
          `${date.format(new Date(run.publishedAt))} SGT · ${run.full ? "Full matrix" : "Targeted run"} #${run.number}${run.inProgress ? (isLive(run) ? " · In progress" : " · Partial") : ""}`
        )
      )
    );
    if (selectedRun && runs.some(({ id }) => String(id) === selectedRun)) {
      runSelect.value = selectedRun;
    }
    if (!get("#message").hidden) get(".directory").open = false;
    renderRun();
    get("#message").hidden = true;
    get("#results").hidden = false;
  }

  function renderSummary(projects, references, metric, viewKey) {
    const words = metricText[metric];
    if (views[viewKey]?.endToEnd) {
      // A DOM headline here would credit realmPool's own speedup to the DOM.
      const note = create("article", undefined, "tile tile-note");
      note.append(create("h2", "No headline for end-to-end rows"));
      const text = create(
        "p",
        "These rows include realmPool's own speedup, so they don't measure the DOM. ",
        "tile-breakdown"
      );
      const matched = viewKey === "realm" && projectRows(run.rows, "realm-matched").length;
      if (matched) {
        const button = create("button", "Show realmPool · matched", "link-button");
        button.type = "button";
        button.addEventListener("click", () => {
          groupSelect.value = "realm-matched";
          renderRows();
        });
        text.append(button);
      } else if (viewKey === "realm") {
        text.append("This run has no matched realmPool baseline.");
      }
      note.append(text);
      get("#summary").replaceChildren(note);
      get("#summary").hidden = false;
      return;
    }
    const tiles = references.map((reference) => {
      const counts = headline(projects, reference, metric);
      const tile = create("article", undefined, "tile");
      const title = create("h2");
      title.append(swatch(reference), `vs ${referenceLabel(reference)}`);
      tile.append(title);
      if (!counts.comparable) {
        tile.append(create("p", `No comparable ${words.label} measurements.`, "tile-lead"));
      } else {
        const lead = create("p", undefined, "tile-lead");
        lead.append(
          create("strong", `${words.win} on ${counts.win} of ${counts.comparable}`),
          ` suites, ${typicalText(counts.typical, metric)}`
        );
        tile.append(lead);
        const parts = [
          `${counts.win} ${words.less}`,
          `${counts.even} even or tied`,
          `${counts.loss} ${words.more}`
        ];
        tile.append(create("p", parts.join(" · "), "tile-breakdown"));
        if (counts.indicative)
          tile.append(
            create(
              "p",
              `${counts.indicative} of these ${counts.indicative === 1 ? "is" : "are"} indicative: a single round or no A/A noise estimate`,
              "tile-breakdown"
            )
          );
      }
      if (counts.invalid || counts.missing) {
        const excluded = [];
        if (counts.invalid) excluded.push(`${counts.invalid} not comparable`);
        if (counts.missing) excluded.push(`${counts.missing} not measured`);
        tile.append(
          create("p", `Excluded: ${excluded.join(", ")} (flagged below)`, "tile-excluded")
        );
      }
      return tile;
    });
    get("#summary").replaceChildren(...tiles);
    get("#summary").hidden = tiles.length === 0;
  }

  function renderChart(projects, references, metric) {
    const words = metricText[metric];
    const figure = get("#chart");
    const entries = projects.map((project) => ({
      project,
      results: references.map((reference) => [reference, verdict(project.pairs[reference], metric)])
    }));
    const comparable = entries.flatMap(({ results }) =>
      results.flatMap(([, result]) => (result.ratio === undefined ? [] : [result.ratio]))
    );
    figure.hidden = comparable.length === 0;
    if (!comparable.length) return figure.replaceChildren();
    const narrow = (root.ownerDocument.defaultView?.innerWidth ?? 1280) < 600;
    const scale = ratioScale(comparable, narrow ? 18 : 7);
    // Rank by the first reference; projects without a comparable first pair follow, by the rest.
    const sortKey = ({ results }) => {
      const [first, ...rest] = results.map(([, result]) => result.ratio);
      if (first !== undefined) return [1, Math.log(first)];
      const other = rest.find((ratio) => ratio !== undefined);
      return other !== undefined ? [0, Math.log(other)] : [-1, 0];
    };
    entries.sort((left, right) => {
      const [a, b] = [sortKey(left), sortKey(right)];
      return b[0] - a[0] || b[1] - a[1];
    });
    const zero = scale.position(1);

    const head = create("div", undefined, "chart-row chart-head");
    head.setAttribute("aria-hidden", "true");
    const axis = create("div", undefined, "chart-plot chart-axis");
    for (const tick of scale.ticks) {
      const label = create("span", ratioText(tick).replace(/\.00×$/, "×"), "tick");
      label.style.left = `${scale.position(tick)}%`;
      axis.append(label);
    }
    const directions = create("div", undefined, "chart-plot chart-directions");
    const left = create("span", `◀ native-dom ${words.more}`, "toward-loss");
    left.style.right = `${100 - zero}%`;
    const right = create("span", `native-dom ${words.less} ▶`, "toward-win");
    right.style.left = `${zero}%`;
    directions.append(left, right);
    const legend = create("div", undefined, "chart-legend");
    for (const reference of references) {
      const item = create("span");
      item.append(swatch(reference), `vs ${referenceLabel(reference)}`);
      legend.append(item);
    }
    if (entries.some(({ results }) => results.some(([, result]) => result.kind === "invalid"))) {
      const striped = create("span");
      striped.append(create("span", undefined, "swatch swatch-striped"), "not comparable (n/c)");
      legend.append(striped);
    }
    if (entries.some(({ results }) => results.some(([, result]) => result.indicative)))
      legend.append(create("span", "~ indicative (single reading)"));
    if (views[groupSelect.value]?.endToEnd)
      legend.append(create("span", "End-to-end: includes realmPool's own speedup", "chart-caveat"));
    head.append(legend, directions, axis);

    const rows = entries.map(({ project, results }) => {
      const row = create("div", undefined, "chart-row");
      const name = create("div", project.project, "chart-name");
      const plot = create("div", undefined, "chart-plot");
      const grid = create("div", undefined, "chart-grid");
      grid.setAttribute("aria-hidden", "true");
      for (const tick of scale.ticks) {
        const line = create("span", undefined, tick === 1 ? "parity" : undefined);
        line.style.left = `${scale.position(tick)}%`;
        grid.append(line);
      }
      const band = create("span", undefined, "even-band");
      band.style.left = `${scale.position(1 / evenBand)}%`;
      band.style.width = `${scale.position(evenBand) - scale.position(1 / evenBand)}%`;
      grid.append(band);
      plot.append(grid);
      const labels = create("div", undefined, "chart-values");
      for (const [reference, result] of results) {
        const pair = project.pairs[reference];
        const ratio = pair && (result.ratio ?? ratioFromValues(pair, metric));
        const track = create("div", undefined, "chart-track");
        const value = create("div", undefined, `chart-value is-${result.kind}`);
        if (positive(ratio)) {
          const end = scale.position(ratio);
          const bar = create(
            "span",
            undefined,
            `chart-bar side-${reference}${result.kind === "invalid" ? " is-invalid" : ""}`
          );
          bar.style.left = `${Math.min(zero, end)}%`;
          bar.style.width = `${Math.max(Math.abs(end - zero), 0.4)}%`;
          if (end <= 0 || end >= 100) bar.classList.add("is-clipped");
          const text =
            result.kind === "invalid"
              ? `${referenceLabel(reference)}: not comparable (${result.reasons.join("; ")})`
              : verdictText(result, reference, metric);
          if (result.indicative) bar.classList.add("is-indicative");
          bar.title = `${project.project}: ${text}${result.indicative ? " (indicative)" : ""}`;
          track.append(bar);
          value.append(
            result.kind === "invalid"
              ? "n/c"
              : `${result.indicative ? "~" : ""}${ratioText(result.ratio)}`
          );
          value.title = text;
        } else {
          value.append("–");
        }
        plot.append(track);
        labels.append(value);
      }
      row.append(name, plot, labels);
      const summary = results
        .map(([reference, result]) =>
          result.kind === "invalid"
            ? `${referenceLabel(reference)} not comparable`
            : verdictText(result, reference, metric)
        )
        .join(", ");
      row.setAttribute("role", "listitem");
      row.setAttribute("aria-label", `${project.project}: ${summary}`);
      return row;
    });
    const list = create("div", undefined, "chart-rows");
    list.setAttribute("role", "list");
    list.append(...rows);
    figure.replaceChildren(head, list);
  }

  function renderRows() {
    const viewKey = groupSelect.value;
    const metric = metrics.querySelector(":checked").value;
    const query = filter.value.trim().toLowerCase();
    const all = projectRows(run.rows, viewKey);
    const references = referencesIn(all);
    renderSummary(all, references, metric, viewKey);
    const projects = all.filter((project) => project.project.toLowerCase().includes(query));
    renderChart(projects, references, metric);

    const nativeHeader = create("th", undefined, "numeric");
    nativeHeader.scope = "col";
    nativeHeader.append(swatch("native-dom"), "native-dom");
    const headers = [Object.assign(create("th", "Project"), { scope: "col" }), nativeHeader];
    for (const reference of references) {
      const header = create("th", undefined, "numeric");
      header.scope = "col";
      header.append(swatch(reference), referenceLabel(reference));
      const version = sharedVersion(all, reference);
      if (version) header.append(create("span", version, "secondary"));
      headers.push(header);
    }
    thead.replaceChildren(...headers);

    const view = views[viewKey];
    get("#method").textContent = view
      ? `${view.description} ${metricText[metric].description}`
      : "This run did not publish any comparison rows.";

    tbody.replaceChildren(
      ...projects.map((project) => {
        const tr = create("tr");
        const name = create("th", project.project);
        name.scope = "row";
        name.append(
          create("span", `${project.pool}${project.endToEnd ? " · end-to-end" : ""}`, "secondary")
        );
        const profiles = profilesLink(run, project, viewKey);
        if (profiles) {
          const anchor = link("CPU profiles ↓", profiles);
          anchor.className = "secondary profiles";
          anchor.title =
            "Download this run's .cpuprofile files (GitHub sign-in needed), then open one in speedscope.app or Chrome DevTools › Performance for a flamegraph.";
          name.append(anchor);
        }
        const left = excludedText(project.excluded);
        if (left?.short) {
          const note = create("span", left.short, "secondary excluded");
          note.title = left.detail;
          name.append(note);
        }
        const results = references.map((reference) => verdict(project.pairs[reference], metric));
        const anyValid = results.some(({ kind }) => !["invalid", "missing"].includes(kind));

        const valueCell = (measure, label) => {
          const td = create("td", undefined, "numeric value");
          td.dataset.label = label;
          td.append(create("span", format(measure?.[metric], metric), "figure"));
          const range = wallRange(measure);
          if (metric === "wallMs" && range && project.rounds > 1) {
            td.append(
              create(
                "span",
                `${(range[0] / 1000).toFixed(2)}–${(range[1] / 1000).toFixed(2)} s`,
                "secondary"
              )
            );
          }
          return td;
        };

        const nativeCell = valueCell(project.native, "native-dom");
        if (!anyValid) nativeCell.classList.add("muted");
        for (const reference of references) {
          const pair = project.pairs[reference];
          const change = pair && historicalChange(pair, metric, run, runs);
          if (change) {
            const delta = `${change.percent > 0 ? "+" : ""}${change.percent.toFixed(1)}%`;
            nativeCell.append(create("span", `${delta} vs run #${change.number}`, "secondary"));
            break;
          }
        }
        tr.append(name, nativeCell);

        references.forEach((reference, index) => {
          const pair = project.pairs[reference];
          const result = results[index];
          if (!pair) {
            const td = create("td", "–", "numeric value muted");
            td.dataset.label = referenceLabel(reference);
            td.append(create("span", "Not run", "secondary"));
            tr.append(td);
            return;
          }
          const td = valueCell(pair.other, referenceLabel(reference));
          td.classList.add(`is-${result.kind}`);
          const badge = create("span", verdictText(result, reference, metric), "verdict");
          td.append(badge);
          if (result.indicative && result.kind !== "invalid") {
            const tag = create("span", "Indicative: single reading", "indicative");
            tag.title = "One timed round, or no A/A noise estimate for this job.";
            td.append(tag);
          }
          const version = pair.other?.domVersion;
          if (version && !sharedVersion(all, reference))
            td.append(create("span", `${referenceLabel(reference)} ${version}`, "secondary"));
          if (result.kind === "invalid") {
            td.append(create("span", result.reasons.join("; "), "reasons"));
          }
          tr.append(td);
        });

        return tr;
      })
    );
    get("#no-rows").textContent =
      run.inProgress && !run.rows.length
        ? "No project has published measurements yet."
        : "No comparisons match this filter.";
    get("#no-rows").hidden = projects.length > 0;
  }

  function renderRun() {
    run = runs.find(({ id }) => String(id) === runSelect.value);
    const missing = run.projects.filter(({ reported }) => !reported);
    const got = run.projects.length - missing.length;
    const finished = run.inProgress
      ? run.projects.filter(({ status }) => status).length
      : run.projects.length;
    const failed = run.projects.filter(({ status }) => status === "failure").length;
    const progress = run.inProgress
      ? `${isLive(run) ? "In progress" : "Partial"} · ${finished} of ${run.projects.length} finished`
      : `${got} / ${run.projects.length} reported`;
    const revision = encodeURIComponent(run.nativeCommit);
    get("#coverage").replaceChildren(
      `${progress}${failed ? ` · ${failed} failed` : ""} · native-dom `,
      link(
        run.nativeCommit.slice(0, 8),
        `https://github.com/Dunqing/native-dom/commit/${revision}`
      ),
      run.nodeVersions?.length
        ? ` · Node ${run.nodeVersions.map((version) => version.replace(/^v/, "")).join(", ")} · `
        : " · ",
      link(
        "Actions run",
        `${repo}/actions/runs/${encodeURIComponent(run.id)}/attempts/${encodeURIComponent(run.attempt)}`
      )
    );
    const details = run.projects.filter(
      ({ status, reported }) => !reported || status === "failure"
    );
    get("#missing").hidden = details.length === 0;
    get("#missing-projects").textContent = details
      .map(({ name, kind, status, reported }) => {
        const label =
          status === "failure"
            ? reported
              ? "failed; partial results shown"
              : "failed"
            : run.inProgress && !status
              ? "not yet reported"
              : "no measurements";
        return `${name} (${kind}: ${label})`;
      })
      .join(", ");
    const previous = groupSelect.value;
    const available = Object.entries(views).filter(
      ([key]) => projectRows(run.rows, key).length > 0
    );
    groupSelect.replaceChildren(...available.map(([key, { label }]) => option(key, label)));
    groupSelect.disabled = available.length === 0;
    if (available.some(([key]) => key === previous)) groupSelect.value = previous;
    renderRows();
  }

  runSelect.addEventListener("change", () => {
    selectedRun = runSelect.value;
    renderRun();
  });
  groupSelect.addEventListener("change", renderRows);
  metrics.addEventListener("change", renderRows);
  // Tick spacing depends on the window width.
  root.ownerDocument.defaultView
    ?.matchMedia?.("(max-width: 599px)")
    .addEventListener?.("change", renderRows);
  filter.addEventListener("input", renderRows);
  update(feed);
  return update;
}

async function start(root) {
  let render;
  let last;
  let previousFeed;
  let live = false;
  async function refresh() {
    try {
      if (!document.hidden || !render) {
        // The public GitHub CDN can cache a URL for five minutes. Only use minute buckets
        // while a run is live; viewers share URLs instead of each bypassing the CDN.
        const interval = live ? 60_000 : 120_000;
        const response = await fetch(`${source}?window=${Math.floor(Date.now() / interval)}`);
        if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
        if (response.status === 404 && last) return;
        const text = response.ok ? await response.text() : '{"version":1,"runs":[]}';
        const feed = text === last ? previousFeed : JSON.parse(text);
        if (feed.version !== 1 || !Array.isArray(feed.runs))
          throw new Error("Unknown benchmark feed format");
        const active = feed.runs.some((run) => isLive(run));
        if (text !== last || active !== live) {
          if (render) render(feed);
          else render = renderDashboard(root, feed);
          last = text;
          previousFeed = feed;
          live = active;
        }
      }
    } catch {
      if (!render)
        root.querySelector("#message").textContent =
          "Could not load benchmark results. Reload this page or open Benchmark runs.";
    } finally {
      setTimeout(refresh, live ? 60_000 : 120_000);
    }
  }
  await refresh();
}

if (typeof document !== "undefined") void start(document.querySelector("#dashboard"));
