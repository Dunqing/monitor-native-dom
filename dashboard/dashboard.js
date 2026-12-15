const repo = "https://github.com/Dunqing/monitor-native-dom";
const source =
  "https://raw.githubusercontent.com/Dunqing/monitor-native-dom/benchmark-data/results.json";
const groups = {
  main: ["Project pool / Jest", "Competing DOMs use the project's worker settings or Jest runner."],
  "realm-matched": [
    "realmPool (matched)",
    "native-dom uses realmPool; happy-dom and jsdom run with Vitest's isolation off."
  ],
  realm: [
    "realmPool (end-to-end)",
    "native-dom uses realmPool; the reference keeps the project's worker settings, so this includes the pool's own speedup."
  ],
  browser: ["Browser mode", "native-dom's simulated browser runs are compared with real Chromium."],
  vm: ["Matched vmForks", "All DOMs use Vitest’s vmForks pool. This is an optional benchmark."]
};
const date = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Singapore"
});
const ratioText = (number) => `${number.toLocaleString("en", { maximumSignificantDigits: 3 })}×`;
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
  const runSelect = get("#run");
  const groupSelect = get("#group");
  const metrics = get(".metrics");
  const filter = get("#project");
  const tbody = get("tbody");
  const ticks = get(".ticks");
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

  function renderRows() {
    const group = groupSelect.value;
    const metric = metrics.querySelector(":checked").value;
    const query = filter.value.trim().toLowerCase();
    const rows = run.rows.filter(
      (row) => row.group === group && row.project.toLowerCase().includes(query)
    );
    const ratios = rows.map((row) => ratioFor(row, metric));
    // A power-of-two scale puts reciprocal ratios equally far from parity.
    const exponent = Math.max(
      1,
      Math.ceil(
        Math.max(
          0,
          ...ratios.flatMap((value) => (value === undefined ? [] : [Math.abs(Math.log2(value))]))
        )
      )
    );
    const position = (value) => 50 + (Math.log2(value) / exponent) * 50;
    ticks.replaceChildren(
      ...(ratios.some(positive)
        ? [1 / 2 ** exponent, 1, 2 ** exponent].map((value) => {
            const label = create("span", ratioText(value));
            label.style.left = `${position(value)}%`;
            return label;
          })
        : [])
    );
    const descriptions = {
      wallMs: "Median elapsed time; ranges show the fastest and slowest timed rounds.",
      peakPssMB: "Peak proportional memory across the process tree, in MB.",
      ownCostMs: "Environment setup plus DOM CPU time, not total runner CPU."
    };
    get("#method").textContent = groups[group]
      ? `${groups[group][1]} ${descriptions[metric]}`
      : "This run did not publish any comparison rows.";
    tbody.replaceChildren(
      ...rows.map((row, index) => {
        const tr = create("tr");
        const name = create("th", row.project);
        name.scope = "row";
        name.append(create("span", row.pool, "secondary"));
        const cell = (measure) => {
          const td = create("td", format(measure?.[metric], metric), "numeric");
          if (metric === "wallMs" && measure?.wallRangeMs && row.rounds > 1) {
            const [min, max] = measure.wallRangeMs;
            td.append(
              create("span", `${(min / 1000).toFixed(2)}–${(max / 1000).toFixed(2)} s`, "secondary")
            );
          }
          return td;
        };
        const ratio = ratios[index];
        const relative = create("td", ratio === undefined ? "–" : ratioText(ratio), "readout");
        if (ratio !== undefined) {
          const track = create("div", undefined, "track");
          track.setAttribute("aria-hidden", "true");
          const dot = create("span", undefined, "point");
          dot.style.left = `${position(ratio)}%`;
          track.title = `${row.project}: ${ratioText(ratio)} relative to ${row.reference}`;
          track.append(dot);
          relative.append(track);
        }
        const notices = [...row.reasons];
        if (metric === "ownCostMs" && row.invalidProfile) notices.push("Invalid CPU profile");
        if (ratio !== undefined && row.tie?.[metric]) notices.push("Within A/A noise (tie)");
        if (ratio !== undefined && row.indicative) notices.push("Indicative");
        const status = create(
          "td",
          notices.join(", ") || (ratio === undefined ? "Not measured" : "Comparable"),
          "status"
        );
        if (
          row.rounds &&
          Number.isFinite(row.native?.passed) &&
          Number.isFinite(row.other?.passed)
        ) {
          status.append(
            create(
              "span",
              `${row.native.passed} / ${row.other.passed} passed · ${row.rounds} planned`,
              "secondary"
            )
          );
        }
        const nativeCell = cell(row.native);
        const change = historicalChange(row, metric, run, runs);
        if (change) {
          const delta = `${change.percent > 0 ? "+" : ""}${change.percent.toFixed(1)}%`;
          nativeCell.append(create("span", `${delta} vs run #${change.number}`, "secondary"));
        }
        tr.append(name, create("td", row.reference), nativeCell, cell(row.other), relative, status);
        return tr;
      })
    );
    get("#no-rows").textContent =
      run.inProgress && !run.rows.length
        ? "No project has published measurements yet."
        : "No comparisons match this filter.";
    get("#no-rows").hidden = rows.length > 0;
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
    const available = Object.entries(groups).filter(([group]) =>
      run.rows.some((row) => row.group === group)
    );
    groupSelect.replaceChildren(...available.map(([group, [label]]) => option(group, label)));
    groupSelect.disabled = available.length === 0;
    if (available.some(([group]) => group === previous)) groupSelect.value = previous;
    renderRows();
  }

  runSelect.addEventListener("change", () => {
    selectedRun = runSelect.value;
    renderRun();
  });
  groupSelect.addEventListener("change", renderRows);
  metrics.addEventListener("change", renderRows);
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
