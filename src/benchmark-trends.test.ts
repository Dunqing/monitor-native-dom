import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

const {
  projectChange,
  projectDrift,
  referenceChange,
  runChanges,
  leadGroup,
  series,
  sparkline,
  trendChart,
  hideTrendTip,
  runCommits,
  trendRuns,
  incomparable,
  pairedCommand
} = await import(new URL("../dashboard/trends.js", import.meta.url).href);

const row = (
  reference: string,
  native: number,
  other: number,
  {
    key = `k-${reference}`,
    ratioKey = undefined as string | undefined,
    noise = 0.02,
    version = undefined as string | undefined,
    reasons = [] as string[]
  } = {}
) => ({
  group: "main",
  project: "query",
  pool: "forks",
  reference,
  native: { wallMs: native, peakPssMB: 100 },
  other: { wallMs: other, peakPssMB: 100, ...(version ? { domVersion: version } : {}) },
  history: { key, ratioKey, wallMs: noise, peakPssMB: noise },
  reasons
});

describe("day-to-day change", () => {
  it("flags native-dom only when every comparable reference saw the same move", () => {
    // native-dom 15% slower; both references unchanged.
    const before = [row("happy-dom", 100, 150), row("jsdom", 100, 200)];
    const slower = [row("happy-dom", 115, 150), row("jsdom", 115, 200)];
    expect(projectChange(before, slower, "wallMs").kind).toBe("slower");
    const faster = [row("happy-dom", 85, 150), row("jsdom", 85, 200)];
    expect(projectChange(before, faster, "wallMs").kind).toBe("faster");
    // Only happy-dom got faster: a reference moved, not native-dom.
    const one = [row("happy-dom", 100, 130), row("jsdom", 100, 200)];
    expect(projectChange(before, one, "wallMs").kind).toBe("same");
  });

  it("ignores moves within the noise or under 5%", () => {
    const before = [row("jsdom", 100, 200, { noise: 0.2 })];
    expect(projectChange(before, [row("jsdom", 115, 200, { noise: 0.2 })], "wallMs").kind).toBe(
      "same"
    );
    const quiet = [row("jsdom", 100, 200, { noise: 0 })];
    expect(projectChange(quiet, [row("jsdom", 104, 200, { noise: 0 })], "wallMs").kind).toBe(
      "same"
    );
    expect(
      referenceChange(quiet[0], row("jsdom", 104, 200, { noise: 0 }), "wallMs").threshold
    ).toBe(Math.log(1.05));
  });

  it("doesn't compare across setup, version or validity changes", () => {
    const before = row("happy-dom", 100, 150, { version: "20.9.0" });
    expect(incomparable(before, row("happy-dom", 100, 150, { version: "20.10.0" }))).toBe(
      "happy-dom 20.9.0 → 20.10.0"
    );
    expect(incomparable(before, row("happy-dom", 100, 150, { key: "other" }))).toBe(
      "setup changed"
    );
    expect(
      projectChange([before], [row("happy-dom", 130, 150, { key: "other" })], "wallMs").kind
    ).toBe("nc");
    const failed = row("happy-dom", 130, 150, { reasons: ["tests failed"] });
    expect(projectChange([before], [failed], "wallMs").kind).toBe("nc");
  });

  it("compares wall time across machines, from 10% on, but not memory", () => {
    const on = (machine: string, native: number, noise = 0.02) =>
      row("jsdom", native, 200, { key: machine, ratioKey: "setup", noise });
    const before = [on("epyc", 100)];
    expect(projectChange(before, [on("xeon", 108)], "wallMs").kind).toBe("same");
    expect(projectChange(before, [on("xeon", 112)], "wallMs").kind).toBe("slower");
    expect(projectChange(before, [on("xeon", 112, 0.15)], "wallMs").kind).toBe("same");
    // On the same machine 5% is still enough.
    expect(projectChange(before, [on("epyc", 108)], "wallMs").kind).toBe("slower");
    expect(projectChange(before, [on("xeon", 112)], "peakPssMB")).toMatchObject({
      kind: "nc",
      changes: [{ reason: "different machine" }]
    });
    // Another setup, or a run from before the second key, still doesn't compare.
    const other = row("jsdom", 112, 200, { key: "xeon", ratioKey: "other" });
    expect(incomparable(before[0], other, "wallMs")).toBe("setup changed");
    expect(incomparable(row("jsdom", 100, 200, { key: "epyc" }), on("xeon", 112), "wallMs")).toBe(
      "setup changed"
    );
  });

  it("flags a steady drift whose steps are each within noise", () => {
    type Rows = ReturnType<typeof row>[];
    // Oldest first: each run's native-dom time.
    const history = (
      natives: number[],
      rows = (native: number, _index: number): Rows => [
        row("happy-dom", native, 150),
        row("jsdom", native, 200)
      ]
    ) =>
      natives
        .map((native, index) => ({
          number: index + 1,
          full: true,
          nativeCommit: `c${index + 1}`,
          rows: rows(native, index)
        }))
        .reverse();
    const drift = (runs: object[]) => projectDrift(runs, "suite", "query");
    const slower = [100, 102, 104, 106, 108, 110, 112];
    const runs = history(slower);
    for (let index = 0; index < runs.length - 1; index++)
      expect(projectChange(runs[index + 1]!.rows, runs[index]!.rows, "wallMs").kind).toBe("same");
    expect(drift(runs)).toMatchObject({ kind: "slower", count: 7, first: { number: 1 } });
    expect(drift(history([...slower].reverse())).kind).toBe("faster");
    // As far apart at the ends, but back and forth between them.
    expect(drift(history([100, 109, 100, 100, 109, 100, 109, 109])).kind).toBe("steady");
    expect(drift(history([100, 101, 100, 102, 101, 102, 101])).kind).toBe("steady");
    expect(drift(history(slower.slice(0, 5)))).toMatchObject({ kind: "short", count: 5 });
    // Only happy-dom got faster: a reference drifted, not native-dom.
    const reference = history(slower, (value) => [
      row("happy-dom", 100, 150 * (100 / value)),
      row("jsdom", 100, 200)
    ]);
    expect(drift(reference).kind).toBe("steady");
    // Runs before a setup change don't count; a run without a result is passed over.
    const changed = history(slower, (native, index) => [
      row("jsdom", native, 200, { key: index < 2 ? "old" : "new" })
    ]);
    expect(drift(changed)).toMatchObject({ kind: "short", count: 5 });
    const missing = history(slower, (native, index) =>
      index === 3 ? [] : [row("jsdom", native, 200)]
    );
    expect(drift(missing)).toMatchObject({ kind: "slower", count: 6 });
  });

  it("compares the selected run with the previous full run", () => {
    const run = (number: number, full: boolean, native: number) => ({
      number,
      full,
      nativeCommit: `c${number}`,
      rows: [row("jsdom", native, 200)]
    });
    const runs = [run(5, false, 200), run(4, true, 115), run(3, true, 100), run(2, false, 50)];
    const history = trendRuns(runs, runs[1]);
    expect(history.map(({ number }: { number: number }) => number)).toEqual([4, 3]);
    const [change] = runChanges(history[0], history[1], "suite");
    expect(change.metrics.wallMs.kind).toBe("slower");
    // Oldest first, as the sparkline draws it.
    const points = series(history, "suite", "query", "jsdom", "wallMs");
    expect(points.map(({ ratio }: { ratio: number }) => ratio.toFixed(2))).toEqual([
      "2.00",
      "1.74"
    ]);
  });

  it("names a setup change in a trend, also across a run without a result", () => {
    const run = (number: number, rows: ReturnType<typeof row>[]) => ({
      number,
      full: true,
      nativeCommit: `c${number}`,
      rows
    });
    const runs = [
      run(4, [row("jsdom", 100, 200, { key: "b" })]),
      run(3, []),
      run(2, [row("jsdom", 100, 200, { key: "a" })]),
      run(1, [row("jsdom", 100, 200, { key: "a" })])
    ];
    const points = series(runs, "suite", "query", "jsdom", "wallMs");
    expect(points.map(({ reason }: { reason?: string }) => reason)).toEqual([
      undefined,
      undefined,
      undefined,
      "setup changed"
    ]);
    expect(points[2].gap).toBe(true);
  });

  it("marks a setup change in a trend only when the ratio moved with it, beyond noise", () => {
    const step = (after: ReturnType<typeof row>) =>
      series(
        [
          { number: 2, full: true, nativeCommit: "c2", rows: [after] },
          { number: 1, full: true, nativeCommit: "c1", rows: [row("jsdom", 100, 200)] }
        ],
        "suite",
        "query",
        "jsdom",
        "wallMs"
      )[1].setupStep;
    expect(step(row("jsdom", 100, 230, { key: "b" }))).toBe(true);
    expect(step(row("jsdom", 100, 170, { key: "b" }))).toBe(true);
    expect(step(row("jsdom", 100, 212, { key: "b" }))).toBe(false);
    expect(step(row("jsdom", 100, 230, { key: "b", noise: 0.3 }))).toBe(false);
    // The same setup: native-dom or the reference moved.
    expect(step(row("jsdom", 100, 230))).toBe(false);
  });

  it("draws one continuous line past missing runs and setup changes", () => {
    const { document } = new Window();
    const draw = (points: object[]) => sparkline(document, [{ reference: "jsdom", points }]).svg;
    const svg = draw([
      { ratio: 2 },
      { gap: true },
      { ratio: 2.4, reason: "setup changed", setupStep: true },
      { ratio: 2.4, reason: "setup changed", setupStep: false },
      { gap: true }
    ]);
    const paths = svg.querySelectorAll("path");
    expect(paths).toHaveLength(1);
    expect(paths[0].getAttribute("d")).toMatch(/^M[^ML]+L[^ML]+L[^ML]+$/);
    // Only the baseline: a setup change that moved the ratio shows as a hollow dot, not a line.
    expect(svg.querySelectorAll("line")).toHaveLength(1);
    expect(
      [...svg.querySelectorAll("circle")].map((dot) => dot.classList.contains("is-setup"))
    ).toEqual([false, true, false]);
    // One dot per value, the last short of the right edge when the newest run has none.
    const dots = [...svg.querySelectorAll("circle")];
    expect(dots).toHaveLength(3);
    expect(Number(dots[2].getAttribute("cx"))).toBeLessThan(200);
    expect(draw([{ gap: true }]).querySelector("path")).toBeNull();
  });

  it("shows one run's ratios at a time in the tooltip", () => {
    const window = new Window();
    const { document } = window;
    const create = (tag: string, text?: string, className?: string) => {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    };
    const run = (number: number) => ({ number, nativeCommit: `c${number}` });
    const chart = trendChart(
      document,
      [
        {
          reference: "jsdom",
          points: [
            { run: run(1), ratio: 2 },
            { run: run(2), gap: true },
            { run: run(3), ratio: 2.5, reason: "setup changed" }
          ]
        }
      ],
      "Wall time",
      create,
      "vueuse"
    );
    document.body.append(chart);
    expect(chart.getAttribute("role")).toBe("slider");
    expect(chart.getAttribute("aria-label")).toBe("vueuse, wall time trend");
    const value = () => chart.getAttribute("aria-valuetext");
    const press = (key: string) => {
      chart.dispatchEvent(new window.KeyboardEvent("keydown", { key }));
      const tips = document.querySelectorAll(".trend-tip");
      expect(tips.length).toBeLessThanOrEqual(1);
      return tips[0]?.textContent;
    };
    expect(press("Home")).toMatch(/Run #1.*2\.00×vs jsdom/);
    expect(value()).toBe("Run #1: native-dom 2.00× ahead of jsdom");
    expect(press("ArrowRight")).toMatch(/Run #2.*no comparable jsdom result/);
    expect(press("End")).toMatch(/Run #3.*2\.50×.*setup changed/);
    expect(press("ArrowRight")).toMatch(/Run #3/);
    expect(value()).toBe(
      "Run #3: native-dom 2.50× ahead of jsdom; since the last result: setup changed"
    );
    expect(chart.getAttribute("aria-valuenow")).toBe("3");
    // Enter opens the shown run's commits, since run 1: run 2 had no result.
    const opened: string[] = [];
    window.open = ((href: string) => void opened.push(href)) as never;
    press("Enter");
    expect(opened).toEqual(["https://github.com/Dunqing/native-dom/compare/c1...c3"]);
    expect(document.querySelector(".trend-tip a")!.getAttribute("href")).toBe(opened[0]);
    hideTrendTip();
    expect(document.querySelector(".trend-tip")).toBeNull();
    expect(chart.querySelector(".spark-cursor")).toBeNull();
  });

  it("links a run without an earlier result, or of the same build, to its commit", () => {
    const point = (nativeCommit: string) => ({ run: { nativeCommit }, ratio: 2 });
    const lines = [{ reference: "jsdom", points: [point("a"), point("a"), point("b")] }];
    const repo = "https://github.com/Dunqing/native-dom";
    expect(runCommits(lines, 0)).toEqual({ text: "a", href: `${repo}/commit/a` });
    expect(runCommits(lines, 1)).toEqual({ text: "a (same build)", href: `${repo}/commit/a` });
    expect(runCommits(lines, 2)).toEqual({ text: "a → b", href: `${repo}/compare/a...b` });
  });

  it("builds the paired-run command for the two builds", () => {
    expect(pairedCommand("query", "aaa", "bbb")).toBe(
      "gh workflow run benchmark.yml -R Dunqing/monitor-native-dom --ref main -f ref=bbb -f baseline=aaa -f suites=suite:query"
    );
  });

  it("follows the project pool, the DOM comparison, even where a suite has realmPool rows", () => {
    const realm = (r: ReturnType<typeof row>) => ({
      ...r,
      group: "realm-matched",
      pool: "realmPool"
    });
    const jest = (r: ReturnType<typeof row>) => ({ ...r, project: "mantine", pool: "jest" });
    // realmPool moved 15% slower; the project pool did not move.
    const before = {
      number: 1,
      nativeCommit: "a",
      rows: [row("jsdom", 100, 200), realm(row("jsdom", 50, 200)), jest(row("jsdom", 100, 200))]
    };
    const after = {
      number: 2,
      nativeCommit: "b",
      rows: [row("jsdom", 100, 200), realm(row("jsdom", 57.5, 200)), jest(row("jsdom", 115, 200))]
    };
    expect(leadGroup(after.rows, "suite", "query")).toBe("main");
    expect(leadGroup(after.rows, "suite", "mantine")).toBe("main");
    // Browser projects follow the project pool too, and realmPool only without it.
    const browser = (r: ReturnType<typeof row>, pool: string) => ({ ...r, group: "browser", pool });
    const browserRows = [
      browser(row("chromium", 50, 100), "realmPool"),
      browser(row("chromium", 100, 100), "threads")
    ];
    expect(leadGroup(browserRows, "browser", "query")).toBe("browser");
    expect(leadGroup(browserRows.slice(0, 1), "browser", "query")).toBe("browser-realm");
    const changes = runChanges(after, before, "suite");
    expect(
      changes.map(({ project, group }: { project: string; group: string }) => [project, group])
    ).toEqual([
      ["mantine", "main"],
      ["query", "main"]
    ]);
    expect(
      changes.map((change: { metrics: { wallMs: { kind: string } } }) => change.metrics.wallMs.kind)
    ).toEqual(["slower", "same"]);
    // The sparkline follows the same rows: the project pool's ratio, 200 / 100.
    const points = series([after, before], "suite", "query", "jsdom", "wallMs");
    expect(points.at(-1).ratio).toBeCloseTo(200 / 100);
  });
});

it("reads a trend point as ahead of, behind or even with the other DOM", async () => {
  const { runText } = await import(new URL("../dashboard/trends.js", import.meta.url).href);
  const text = (ratio: number, tie = false) =>
    runText([{ reference: "jsdom", points: [{ run: { number: 7 }, ratio, tie }] }], 0);
  expect(text(2)).toBe("Run #7: native-dom 2.00× ahead of jsdom");
  expect(text(0.5)).toBe("Run #7: native-dom 2.00× behind jsdom");
  expect(text(1.02, true)).toBe("Run #7: native-dom 1.02× even with jsdom");
});
