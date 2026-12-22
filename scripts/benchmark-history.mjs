// The permanent record on the benchmark-data branch, history.jsonl: one line per finished full
// run, oldest first. results.json keeps every detail but only of the latest runs. A line is the
// run as results.json has it, less what no trend needs, so dashboard/trends.js reads both.
const groups = new Set(["main", "realm", "browser"]);

/** An object's named fields that have a value. */
const pick = (object, names) =>
  Object.fromEntries(
    names.flatMap((name) => (object?.[name] == null ? [] : [[name, object[name]]]))
  );
const sideFields = ["wallMs", "peakPssMB", "ownCostMs", "passed", "domVersion"];
const rounded = (value) =>
  typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(6)) : value;
const side = (values) =>
  Object.fromEntries(
    Object.entries(pick(values, sideFields)).map(([name, value]) => [name, rounded(value)])
  );

/** The left-out test counts that aren't zero; `{}` when there are none. */
const leftOutCounts = (excluded) =>
  Object.fromEntries(
    Object.entries(excluded).filter(([, value]) =>
      typeof value === "object" ? Object.keys(value ?? {}).length : value
    )
  );

const historyRow = (row) => ({
  ...pick(row, ["group", "project", "pool", "reference", "endToEnd", "parts"]),
  ...(row.machine?.cpu ? { machine: { cpu: row.machine.cpu } } : {}),
  ...(row.native ? { native: side(row.native) } : {}),
  ...(row.other ? { other: side(row.other) } : {}),
  noise: Object.fromEntries(
    Object.entries({ ...pick(row.history, ["wallMs", "peakPssMB"]), ...row.noise }).map(
      ([metric, value]) => [metric, rounded(value)]
    )
  ),
  ...pick(row, ["tie"]),
  ...(row.excluded ? { excluded: leftOutCounts(row.excluded) } : {}),
  ...(row.history ? { history: pick(row.history, ["key", "ratioKey"]) } : {}),
  ...(row.reasons?.length ? { reasons: row.reasons } : {})
});

export const historyRun = (run) => ({
  ...pick(run, ["id", "number", "attempt", "publishedAt", "full", "nativeCommit", "nodeVersions"]),
  projects: run.projects.map((project) => pick(project, ["name", "kind", "reported", "status"])),
  rows: run.rows.filter(({ group }) => groups.has(group)).map(historyRow)
});

/** The runs of a history file, oldest first. */
export const readHistory = (text) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** The history with every finished full run in `runs` added, or replaced when it has changed. */
export function updateHistory(text, runs) {
  const lines = new Map(readHistory(text).map((run) => [run.id, run]));
  for (const run of runs) if (run.full && !run.inProgress) lines.set(run.id, historyRun(run));
  return [...lines.values()]
    .sort((a, b) => a.number - b.number)
    .map((run) => `${JSON.stringify(run)}\n`)
    .join("");
}
