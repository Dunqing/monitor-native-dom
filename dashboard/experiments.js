// Experiments: a native-dom build (usually a branch) paired against its base (usually main) on
// one runner, round by round. They are listed apart from the daily runs.

const nativeRepo = "https://github.com/Dunqing/native-dom";
const repo = "https://github.com/Dunqing/monitor-native-dom";
const shown = 3;
const words = {
  wall: { faster: "faster", slower: "slower" },
  memory: { faster: "less memory", slower: "more memory" }
};
const date = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Singapore"
});
const percent = (value) => `${Math.abs(value * 100).toFixed(Math.abs(value) < 0.1 ? 1 : 0)}%`;
const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

/** "▲ 12% faster", "≈ −2.8%" (within noise), and so on, for one metric of one row. */
export function experimentVerdict(result, metric) {
  if (!result || result.verdict === "failed" || !positive(result.ratio?.median))
    return { kind: "invalid", text: "n/c" };
  // The change between the medians shown beside it, so the two always agree; the verdict itself
  // comes from the per-round ratios. Older feeds without medians fall back to those.
  const [base, head] =
    metric === "memory" ? [result.baseMB, result.headMB] : [result.baseMs, result.headMs];
  const change = (positive(base) && positive(head) ? head / base : result.ratio.median) - 1;
  const noise = [result.aa?.min, result.aa?.max].filter(positive).map((value) => value - 1);
  const band = noise.length ? Math.max(...noise.map(Math.abs)) : undefined;
  const detail = band === undefined ? undefined : `noise ±${percent(band)}`;
  if (result.verdict === "within noise")
    return {
      kind: "even",
      text: `≈ ${Math.abs(change) < 0.0005 ? "" : change > 0 ? "+" : "−"}${percent(change)}`,
      title: "Within noise",
      detail
    };
  return {
    kind: result.verdict === "faster" ? "win" : "loss",
    text: `${result.verdict === "faster" ? "▲" : "▼"} ${percent(change)} ${words[metric][result.verdict]}`,
    detail
  };
}

// A ref given as a full commit reads better short.
const refText = (ref) => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref);
const seconds = (ms) => (positive(ms) ? `${(ms / 1000).toFixed(2)} s` : undefined);
const megabytes = (mb) => (positive(mb) ? `${mb.toFixed(0)} MB` : undefined);

/**
 * Renders the experiments into `section`, newest first; older ones fold away. `create(tag,
 * text, className)` and `link(text, href)` build the DOM.
 */
export function renderExperiments(section, experiments, { create, link }) {
  const list = [...(experiments ?? [])].sort((a, b) => b.number - a.number);
  section.hidden = list.length === 0;
  const body = section.querySelector(".experiments-body");
  // A refresh keeps the cards the reader opened.
  const opened = new Set(
    [...body.querySelectorAll("details[open]")].map((node) => node.dataset.key)
  );
  const cards = list.map((experiment) => {
    const node = card(experiment, { create, link });
    node.dataset.key = String(experiment.id);
    node.open = opened.has(node.dataset.key);
    return node;
  });
  if (cards.length <= shown) {
    body.replaceChildren(...cards);
    return;
  }
  const older = create("details", undefined, "experiments-older");
  older.dataset.key = "older";
  older.open = opened.has("older");
  const count = cards.length - shown;
  older.append(
    create("summary", `${count} older ${count === 1 ? "experiment" : "experiments"}`),
    ...cards.slice(shown)
  );
  body.replaceChildren(...cards.slice(0, shown), older);
}

function card(experiment, { create, link }) {
  const article = create("details", undefined, "experiment");
  const head = create("summary");
  const title = create("h3");
  title.append(
    create("code", refText(experiment.head.ref)),
    create("span", " vs ", "secondary-inline"),
    create("code", refText(experiment.base.ref))
  );
  const verdicts = experiment.rows.map((row) => experimentVerdict(row.wall, "wall").kind);
  const count = (kind) => verdicts.filter((verdict) => verdict === kind).length;
  const outcome = [
    `${count("loss")} slower`,
    `${count("win")} faster`,
    `${count("even")} within noise`,
    count("invalid") && `${count("invalid")} not comparable`
  ].filter(Boolean);
  const meta = create("p", undefined, "secondary");
  meta.append(
    link(
      `${experiment.base.commit.slice(0, 7)} → ${experiment.head.commit.slice(0, 7)}`,
      `${nativeRepo}/compare/${encodeURIComponent(experiment.base.commit)}...${encodeURIComponent(experiment.head.commit)}`
    ),
    `${experiment.threshold ? ` · counts past ${experiment.threshold}% and A/A noise` : ""} · `,
    link(
      `Run #${experiment.number}`,
      `${repo}/actions/runs/${encodeURIComponent(experiment.id)}/attempts/${encodeURIComponent(experiment.attempt)}`
    )
  );
  head.append(
    title,
    create(
      "span",
      `${date.format(new Date(experiment.publishedAt))} · wall time: ${outcome.join(", ")}`,
      "secondary"
    )
  );
  article.append(head, meta);

  const table = create("table", undefined, "experiment-table");
  const columns = create("colgroup");
  for (const name of ["project", "pool", "metric", "metric"])
    columns.append(create("col", undefined, `col-${name}`));
  table.append(columns);
  const top = create("tr");
  for (const title of ["Project", "Pool", "Wall time", "Peak memory"])
    top.append(create("th", title));
  table.append(create("thead"));
  table.tHead.append(top);
  const tbody = create("tbody");
  // realmPool, native-dom's default, first for each project.
  const rows = [...experiment.rows].sort(
    (a, b) =>
      a.project.localeCompare(b.project) ||
      (a.pool === "realm" ? 0 : 1) - (b.pool === "realm" ? 0 : 1)
  );
  for (const [index, row] of rows.entries()) {
    const tr = create("tr");
    // One project name for its pools' rows.
    if (rows[index - 1]?.project !== row.project) {
      const name = create("th", row.project);
      name.scope = "rowgroup";
      name.rowSpan = rows.filter(({ project }) => project === row.project).length;
      tr.append(name);
    }
    tr.append(create("td", row.pool === "realm" ? "realmPool" : "Project pool"));
    for (const [metric, from, to] of [
      ["wall", seconds(row.wall?.baseMs), seconds(row.wall?.headMs)],
      ["memory", megabytes(row.memory?.baseMB), megabytes(row.memory?.headMB)]
    ]) {
      const result = experimentVerdict(row[metric], metric);
      const td = create("td");
      const chip = create("span", result.text, `chip-key change-chip is-${result.kind}`);
      if (result.title) chip.title = result.title;
      td.append(chip);
      const notes = [from && to ? `${from} → ${to}` : undefined, result.detail].filter(Boolean);
      if (notes.length) td.append(create("span", notes.join(" · "), "secondary"));
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  // A run where every project failed has no rows: list them below instead of an empty table.
  if (rows.length) {
    const scroller = create("div", undefined, "scroller");
    scroller.append(table);
    article.append(scroller);
  }
  const missing = experiment.projects.filter(({ reported }) => !reported).map(({ name }) => name);
  if (missing.length)
    article.append(create("p", `No result: ${missing.join(", ")}`, "experiment-missing"));
  return article;
}
