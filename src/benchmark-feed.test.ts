import { describe, expect, it } from "vitest";
import { dashboardRun } from "./benchmark-dashboard.js";

const { updateFeed } = await import(
  new URL("../scripts/update-benchmark-feed.mjs", import.meta.url).href
);
const { orderedRuns } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);

const metadata = {
  id: 40,
  number: 4,
  attempt: 1,
  full: true,
  nativeCommit: "abcdef",
  publishedAt: "2026-12-15T01:00:00.000Z"
};
const matrix = [
  { id: "suite-vueuse", kind: "suite", name: "vueuse" },
  { id: "browser-vueuse", kind: "browser", name: "vueuse" }
] as const;
const project = (id: string, status: "success" | "failure", attempt = 1) =>
  dashboardRun([], [...matrix], { ...metadata, attempt }, { id, status });
const empty = { version: 1, runs: [] };

const suiteRow = { group: "main", project: "vueuse", native: { wallMs: 5 } };
const browserRow = { group: "browser", project: "vueuse", native: { wallMs: 8 } };

describe("incremental benchmark feed", () => {
  it("merges project statuses and never replaces another project's rows", () => {
    const first = { ...project("suite-vueuse", "success"), rows: [suiteRow] };
    const second = { ...project("browser-vueuse", "failure"), rows: [browserRow] };
    const feed = updateFeed(updateFeed(empty, first), second);
    expect(feed.runs[0].inProgress).toBe(true);
    expect(feed.runs[0].rows).toEqual([suiteRow, browserRow]);
    expect(feed.runs[0].projects.map(({ status }: { status: string }) => status)).toEqual([
      "success",
      "failure"
    ]);
    expect(updateFeed(feed, first)).toBe(feed);
  });

  it("archives final measurements while retaining job outcomes, and ignores late writes", () => {
    const first = project("suite-vueuse", "failure");
    const archived = { ...dashboardRun([], [...matrix], metadata), rows: [suiteRow, browserRow] };
    const feed = updateFeed(updateFeed(empty, first), archived);
    expect(feed.runs[0]).toMatchObject({
      inProgress: false,
      projects: [{ status: "failure" }, { name: "vueuse" }],
      rows: [suiteRow, browserRow]
    });
    expect(updateFeed(feed, project("browser-vueuse", "success"))).toBe(feed);
  });

  it("keeps each project's CPU-profile link through the final report", () => {
    const url = "https://github.com/Dunqing/monitor-native-dom/actions/runs/40/artifacts/9";
    const withProfiles = dashboardRun([], [...matrix], metadata, {
      id: "suite-vueuse",
      status: "success",
      profiles: url
    });
    const merged = updateFeed(empty, withProfiles);
    expect(merged.runs[0].projects[0].profiles).toBe(url);
    const archived = updateFeed(merged, dashboardRun([], [...matrix], metadata));
    expect(archived.runs[0].projects[0]).toMatchObject({ status: "success", profiles: url });
    expect(archived.runs[0].projects[1].profiles).toBeUndefined();
  });

  it("accepts only this repository's own run downloads as profile links", async () => {
    const { profilesUrl } = await import("./benchmark-dashboard.js");
    const url = "https://github.com/Dunqing/monitor-native-dom/actions/runs/40/artifacts/9";
    expect(profilesUrl(url, 40)).toBe(url);
    expect(profilesUrl(url, 41)).toBeUndefined();
    expect(
      profilesUrl("https://github.com/other/repo/actions/runs/40/artifacts/9", 40)
    ).toBeUndefined();
    expect(profilesUrl("", 40)).toBeUndefined();
  });

  it("does not merge results from different retry attempts", () => {
    const first = { ...project("suite-vueuse", "success"), rows: [suiteRow] };
    const retried = project("browser-vueuse", "failure", 2);
    const feed = updateFeed(updateFeed(empty, first), retried);
    expect(feed.runs[0].rows).toEqual([]);
    expect(feed.runs[0].projects[0].status).toBeUndefined();
    expect(updateFeed(feed, first)).toBe(feed);
  });

  it("keeps the results of projects that a retry of the failed jobs did not run again", () => {
    const cpuBreakdown = "cpu-breakdown/40/suite-vueuse.json";
    const first = project("suite-vueuse", "success");
    first.projects[0]!.cpuBreakdown = cpuBreakdown;
    const failed = updateFeed(updateFeed(empty, first), project("browser-vueuse", "failure"));
    const final = (attempt: number) => dashboardRun([], [...matrix], { ...metadata, attempt });
    const results = (feed: {
      runs: { projects: { status?: string; cpuBreakdown?: string }[] }[];
    }) => feed.runs[0]!.projects.map(({ status, cpuBreakdown }) => [status, cpuBreakdown]);

    const retried = updateFeed(
      updateFeed(failed, final(1)),
      project("browser-vueuse", "success", 2)
    );
    // Until the retry's report, only what it ran counts as finished.
    expect(results(retried)).toEqual([
      [undefined, undefined],
      ["success", undefined]
    ]);
    const done = updateFeed(retried, final(2));
    expect(results(done)).toEqual([
      ["success", cpuBreakdown],
      ["success", undefined]
    ]);
    expect(done.runs[0].projects[0]).not.toHaveProperty("earlier");
    // A retry of the summary alone, and a second retry after an unfinished one.
    expect(results(updateFeed(failed, final(2)))[1]).toEqual(["failure", undefined]);
    const again = updateFeed(retried, project("browser-vueuse", "failure", 3));
    expect(results(updateFeed(again, final(3)))).toEqual([
      ["success", cpuBreakdown],
      ["failure", undefined]
    ]);
  });

  it("keeps no earlier result when every project ran again", () => {
    const failed = updateFeed(
      updateFeed(empty, project("suite-vueuse", "success")),
      project("browser-vueuse", "failure")
    );
    // The first project's publish job was lost in the second attempt.
    const retried = updateFeed(failed, project("browser-vueuse", "success", 2));
    const report = dashboardRun([], [...matrix], { ...metadata, attempt: 2, ranAll: true });
    for (const feed of [updateFeed(retried, report), updateFeed(failed, report)]) {
      expect(feed.runs[0].projects[0].status).toBeUndefined();
      expect(feed.runs[0]).not.toHaveProperty("ranAll");
    }
    expect(updateFeed(retried, report).runs[0].projects[1].status).toBe("success");
  });

  it("opens with the latest finished full run and links to the one in progress", async () => {
    const { defaultRun, runNotice } = await import(
      new URL("../dashboard/dashboard.js", import.meta.url).href
    );
    const now = Date.parse(metadata.publishedAt);
    const active = { ...project("suite-vueuse", "success"), id: 50, number: 5 };
    const full = { ...metadata, id: 30, number: 3, projects: [] };
    const older = { ...full, id: 10, number: 1 };
    const targeted = { ...full, id: 40, number: 4, full: false };
    const runs = orderedRuns([older, full, active, targeted]);
    expect(runs).toEqual([active, targeted, full, older]);
    expect(defaultRun(runs, now)).toBe(full);
    // With no finished full run, the one in progress is all there is.
    expect(defaultRun([targeted, active], now)).toBe(active);

    const notice = (shown: object, at = now) =>
      runNotice(runs, shown, at)
        .map((part: string | { text: string }) => (typeof part === "string" ? part : part.text))
        .join("");
    const total = matrix.length;
    expect(notice(full)).toBe(`Run #5 is in progress: 1 of ${total} projects finished.`);
    expect(notice(older)).toBe(
      `Newer results: run #3. Run #5 is in progress: 1 of ${total} projects finished.`
    );
    expect(notice(active)).toBe(
      "Run #5 is still in progress, so these figures cover only part of it. Show run #3, the latest finished run"
    );
    // A run that stopped publishing is not in progress any more.
    expect(notice(full, now + 9 * 3_600_000)).toBe("");
  });

  it("opens with the last results when a newer run measured nothing", async () => {
    const { defaultRun, runNotice } = await import(
      new URL("../dashboard/dashboard.js", import.meta.url).href
    );
    const { trendRuns } = await import(new URL("../dashboard/trends.js", import.meta.url).href);
    const now = Date.parse(metadata.publishedAt);
    const run = (number: number, reported: boolean) => ({
      ...metadata,
      id: number,
      number,
      projects: [{ name: "vueuse", kind: "suite", reported }]
    });
    const [good, empty, next] = [run(1, true), run(2, false), run(3, true)];
    const notice = (runs: object[], shown: object) =>
      runNotice(runs, shown, now)
        .map((part: string | { text: string }) => (typeof part === "string" ? part : part.text))
        .join("");
    expect(defaultRun([empty, good], now)).toBe(good);
    expect(notice([empty, good], good)).toBe("Run #2 measured nothing.");
    expect(notice([empty, good], empty)).toBe("Run #2 measured nothing. Show run #1.");
    // The next run compares with the last results, and nothing more is said.
    expect(trendRuns([next, empty, good], next)).toEqual([next, good]);
    expect(notice([next, empty, good], next)).toBe("");
    expect(notice([next, empty, good], empty)).toBe(
      "Run #2 measured nothing. Newer results: run #3."
    );
    expect(defaultRun([empty], now)).toBe(empty);
  });

  it("stops treating an unfinished run as live once a newer full run finished after it", async () => {
    const { isLive } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);
    const at = (hours: number) =>
      new Date(Date.parse(metadata.publishedAt) + hours * 3_600_000).toISOString();
    const now = Date.parse(at(3));
    const cancelled = { ...metadata, number: 18, full: true, inProgress: true, updatedAt: at(0) };
    expect(isLive(cancelled, now, [cancelled])).toBe(true);
    // A newer full run that is still going may have other inputs, so it can overlap: no proof.
    const running = { ...metadata, number: 19, full: true, inProgress: true, updatedAt: at(2) };
    expect(isLive(cancelled, now, [cancelled, running])).toBe(true);
    // A newer targeted run that finished proves nothing either.
    const targeted = { ...metadata, number: 20, full: false, inProgress: false, updatedAt: at(2) };
    expect(isLive(cancelled, now, [cancelled, targeted])).toBe(true);
    const finished = { ...running, inProgress: false };
    expect(isLive(cancelled, now, [cancelled, finished])).toBe(false);
    // Still publishing after that run finished: an overlapping run, or a re-run attempt.
    const publishing = { ...cancelled, updatedAt: at(2.5) };
    expect(isLive(publishing, now, [publishing, finished])).toBe(true);
  });
});
