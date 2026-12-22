import { expect, it } from "vitest";

const load = (path: string) => import(new URL(path, import.meta.url).href);
const { findAlerts, planAlert } = await load("../scripts/benchmark-alert.mjs");
const { historyRun, readHistory, updateHistory } = await load("../scripts/benchmark-history.mjs");

interface Options {
  commit?: string;
  setup?: string;
  reported?: boolean;
}

/** A finished full run of one project, `ratio` times faster than both references. */
const run = (number: number, ratio: number | undefined, options: Options = {}) => ({
  id: number * 10,
  number,
  attempt: 1,
  publishedAt: "2026-12-22T00:00:00.000Z",
  full: true,
  nativeCommit: options.commit ?? `${number}`.padStart(40, "0"),
  projects: [
    { name: "antd", kind: "suite", reported: options.reported ?? true, status: "success" },
    { name: "other", kind: "suite", reported: options.reported ?? true, status: "success" }
  ],
  rows:
    ratio === undefined
      ? []
      : ["happy-dom", "jsdom"].map((reference) => ({
          group: "main",
          project: "antd",
          reference,
          native: { wallMs: 1000 / ratio, wallRangeMs: [1, 2] },
          other: { wallMs: 1000, domVersion: "1.0.0" },
          noise: { wallMs: 0.02 },
          history: { key: options.setup ?? "a", ratioKey: options.setup ?? "a", wallMs: 0.02 },
          reasons: []
        }))
});
/** Runs #1, #2… with these ratios. */
const runs = (...ratios: (number | undefined)[]) =>
  ratios.map((ratio, index) => run(index + 1, ratio));
const ids = (history: object[], accepted?: Set<string>) =>
  findAlerts(history, accepted).map(({ id }: { id: string }) => id);

it("raises a slowdown when it repeats, or at once when it is well beyond the noise", () => {
  expect(ids(runs(1.5, 1.5, 1.4))).toEqual([]);
  expect(ids(runs(1.5, 1.5, 1.4, 1.5))).toEqual([]);
  expect(ids(runs(1.5, 1.5, 1.4, 1.4))).toEqual(["slower:suite-antd:3"]);
  expect(ids(runs(1.5, 1.5, 1.2))).toEqual(["slower:suite-antd:3"]);
  // The id stays while the slowdown does, and one good run doesn't end it.
  expect(ids(runs(1.5, 1.5, 1.2, 1.2, 1.5, 1.2))).toEqual(["slower:suite-antd:3"]);
  expect(ids(runs(1.5, 1.5, 1.2, 1.5, 1.5))).toEqual([]);
});

it("ignores one build measured twice, and ends when the setup changes", () => {
  const same = "f".repeat(40);
  expect(ids([run(1, 1.5, { commit: same }), run(2, 1.2, { commit: same })])).toEqual([]);
  expect(ids([...runs(1.5, 1.2), run(3, 1.2, { setup: "b" })])).toEqual([]);
});

it("doesn't raise an accepted slowdown again, but does raise the next one", () => {
  const accepted = new Set(["slower:suite-antd:2"]);
  expect(ids(runs(1.5, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2), accepted)).toEqual([]);
  expect(ids(runs(1.5, 1.2, 1.2, 0.9), accepted)).toEqual(["slower:suite-antd:4"]);
});

it("raises slow drift that no single step shows, once", () => {
  const drift = runs(1.5, 1.48, 1.46, 1.44, 1.42, 1.4, 1.38);
  const found = ids(drift);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatch(/^drift:suite-antd:\d+$/);
  expect(ids(drift, new Set(found))).toEqual([]);
  // A listed slowdown explains the drift it causes.
  expect(ids(runs(1.5, 1.5, 1.5, 1.2, 1.19, 1.18, 1.17))).toEqual(["slower:suite-antd:4"]);
});

it("raises a project that stopped reporting, and a run that measured nothing", () => {
  expect(ids(runs(1.5, undefined))).toEqual([]);
  expect(ids(runs(1.5, undefined, undefined))).toEqual(["missing:suite-antd:2"]);
  expect(ids(runs(1.5, undefined, undefined, 1.5, 1.5))).toEqual([]);
  const empty = run(3, undefined, { reported: false });
  expect(ids([...runs(1.5, 1.5), empty])).toEqual(["empty:3"]);
  expect(ids([...runs(1.5, 1.5), empty, run(4, 1.5)])).toEqual([]);
});

it("opens, updates and closes one issue", () => {
  const bot = { login: "github-actions[bot]" };
  const bad = runs(1.5, 1.5, 1.2);
  expect(planAlert(runs(1.5, 1.5), [])).toEqual([]);
  const [create, ...rest] = planAlert(bad, [], { assignee: "someone" });
  expect(rest).toEqual([]);
  expect(create).toMatchObject({
    method: "POST",
    path: "issues",
    body: { title: "Benchmarks: antd slower", assignees: ["someone"] }
  });
  expect(create.body.body).toContain("20% slower since run [#3]");
  expect(create.body.body).toContain("-f suites=suite:antd");

  const open = { number: 7, state: "open", user: bot, ...create.body };
  // A repeated report changes nothing, and nobody else's issue counts.
  expect(planAlert(bad, [open])).toEqual([]);
  expect(planAlert(bad, [{ ...open, user: { login: "someone" } }])[0].path).toBe("issues");
  // An edit notifies nobody, so only a new entry comments.
  expect(
    planAlert([...bad, run(4, 1.2)], [open]).map(({ path }: { path: string }) => path)
  ).toEqual(["issues/7"]);
  const nothing = run(4, undefined, { reported: false });
  expect(planAlert([...bad, nothing], [open]).map(({ path }: { path: string }) => path)).toEqual([
    "issues/7",
    "issues/7/comments"
  ]);

  // Closed by a person: accepted. Closed by the workflow: the list is emptied.
  expect(planAlert(bad, [{ ...open, state: "closed" }])).toEqual([]);
  const [comment, close] = planAlert([...bad, run(4, 1.5), run(5, 1.5)], [open]);
  expect(comment.path).toBe("issues/7/comments");
  expect(close.body).toMatchObject({ state: "closed" });
  expect(close.body.body).toContain("<!-- benchmark-alert [] -->");
});

it("keeps every finished full run in the history", () => {
  const [first, second] = runs(1.5, 1.4);
  const text = updateHistory("", [second, { ...run(3, 1.5), inProgress: true }, first]);
  expect(readHistory(text).map(({ number }: { number: number }) => number)).toEqual([1, 2]);
  // Runs that left the feed stay; a later attempt replaces its run.
  const later = updateHistory(text, [{ ...second, attempt: 2 }]);
  expect(readHistory(later).map(({ attempt }: { attempt: number }) => attempt)).toEqual([1, 2]);
  expect(updateHistory(later, [{ ...second, attempt: 2 }])).toBe(later);
  expect(historyRun(first).rows[0]).toMatchObject({
    native: { wallMs: 666.667 },
    other: { wallMs: 1000, domVersion: "1.0.0" },
    history: { key: "a", ratioKey: "a" }
  });
});
