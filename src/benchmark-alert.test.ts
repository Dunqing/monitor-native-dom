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

it("measures from a project's level, which one odd run doesn't set", () => {
  // An unusually fast run makes the normal ones after it look slow.
  expect(ids(runs(1.5, 1.5, 1.62, 1.5, 1.5, 1.5))).toEqual([]);
  expect(ids(runs(1.5, 1.62, 1.5, 1.5, 1.5))).toEqual([]);
  // The level is the project's own: a slowdown that lands while it has no result still counts.
  const gap = runs(1.5, 1.5, 1.5, undefined, undefined, 1.05, 1.05);
  expect(ids(gap)).toEqual(["slower:suite-antd:6"]);
});

it("ignores one build measured twice", () => {
  const same = "f".repeat(40);
  expect(ids([run(1, 1.5), run(2, 1.5, { commit: same }), run(3, 1.2, { commit: same })])).toEqual(
    []
  );
});

it("keeps a slowdown until half of it is back, whatever the machine", () => {
  const other = (number: number, ratio: number) => {
    const result = run(number, ratio);
    for (const row of result.rows) row.history.key = "other machine";
    return result;
  };
  const slow = runs(1.5, 1.5, 1.38, 1.38);
  expect(ids(slow)).toEqual(["slower:suite-antd:3"]);
  // Between machines 8% is within the noise, but nothing has come back.
  expect(ids([...slow, other(5, 1.38), other(6, 1.38)])).toEqual(["slower:suite-antd:3"]);
  expect(ids([...slow, other(5, 1.47), other(6, 1.47)])).toEqual([]);
});

it("keeps watching while one reference still compares", () => {
  const slow = runs(1.5, 1.5, 1.2);
  const updated = run(4, 1.2);
  Object.assign(updated.rows[0].other, { domVersion: "2.0.0" });
  updated.rows[0].history = { key: "b", ratioKey: "b", wallMs: 0.02 };
  expect(ids([...slow, updated])).toEqual(["slower:suite-antd:3"]);
  expect(ids([...slow, run(4, 1.2, { setup: "b" })])).toEqual([]);
});

it("lists a further slowdown as its own, and leaves accepted ones out", () => {
  const twice = runs(1.5, 1.5, 1.2, 1.2, 1.2, 0.8, 0.8);
  expect(ids(twice)).toEqual(["slower:suite-antd:3", "slower:suite-antd:6"]);
  expect(ids(twice, new Set(["slower:suite-antd:3"]))).toEqual(["slower:suite-antd:6"]);
  expect(ids(twice, new Set(ids(twice)))).toEqual([]);
});

it("asks for a larger loss from browser projects", () => {
  const browser = (...ratios: number[]) =>
    runs(...ratios).map((result) => ({
      ...result,
      projects: result.projects.map((project) => ({ ...project, kind: "browser" })),
      rows: result.rows.map((row) => ({ ...row, group: "browser" }))
    }));
  expect(ids(browser(1.5, 1.5, 1.38, 1.38))).toEqual([]);
  expect(ids(browser(1.5, 1.5, 1.32, 1.32))).toEqual(["slower:browser-antd:3"]);
});

it("raises slow drift that no single step shows, once", () => {
  const drift = runs(1.5, 1.48, 1.46, 1.44, 1.42, 1.4, 1.38);
  const found = ids(drift);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatch(/^drift:suite-antd:\d+$/);
  expect(ids(drift, new Set(found))).toEqual([]);
  // What is left of a slowdown that was partly fixed is no drift.
  const before = [1.5, 1.51, 1.49, 1.52, 1.5, 1.48, 1.51, 1.5];
  const partly = runs(...before, 1.1, 1.1, 1.1, 1.35, 1.36, 1.35, 1.36, 1.35, 1.36);
  for (let count = 9; count <= partly.length; count++)
    expect(ids(partly.slice(0, count), new Set(["slower:suite-antd:9"]))).toEqual([]);
  // A listed slowdown explains the drift it causes.
  expect(ids(runs(1.5, 1.5, 1.5, 1.2, 1.19, 1.18, 1.17))).toEqual(["slower:suite-antd:4"]);
});

it("raises a project that stopped reporting, and a run that measured nothing", () => {
  expect(ids(runs(1.5, undefined))).toEqual([]);
  expect(ids(runs(1.5, undefined, undefined))).toEqual(["missing:suite-antd:2"]);
  expect(ids(runs(1.5, undefined, undefined, 1.5, 1.5))).toEqual([]);
  expect(ids(runs(1.5, undefined, undefined, 1.5, undefined, 1.5))).toEqual([
    "missing:suite-antd:2"
  ]);
  const empty = run(3, undefined, { reported: false });
  expect(ids([...runs(1.5, 1.5), empty])).toEqual(["empty:3"]);
  // A build that stays broken is one problem.
  expect(ids([...runs(1.5, 1.5), empty, run(4, undefined, { reported: false })])).toEqual([
    "empty:3"
  ]);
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
    "issues/7/comments",
    "issues/7"
  ]);

  // Closed by a person: accepted. Closed by the workflow: the list is emptied.
  expect(planAlert(bad, [{ ...open, state: "closed" }])).toEqual([]);
  const [comment, close] = planAlert([...bad, run(4, 1.5), run(5, 1.5)], [open]);
  expect(comment.path).toBe("issues/7/comments");
  expect(close.body).toMatchObject({ state: "closed" });
  expect(close.body.body).toContain("<!-- benchmark-alert [] -->");
  expect(comment.body.body).toContain("Nothing left to look at");
  // A setup change says nothing about the slowdown.
  const [changed] = planAlert([...bad, run(4, 1.2, { setup: "b" })], [open]);
  expect(changed.body.body).toContain("don't compare: antd");

  // A paired run can't measure a suite that runs in parts.
  const split = bad.map((result) => ({
    ...result,
    rows: result.rows.map((row) => ({ ...row, parts: 12 }))
  }));
  expect(planAlert(split, [])[0].body.body).not.toContain("gh workflow run");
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
