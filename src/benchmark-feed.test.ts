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

  it("shows an active run first and falls back to the latest complete full run", () => {
    const active = { ...project("suite-vueuse", "success"), full: false };
    const full = { ...metadata, id: 30, number: 3 };
    const targeted = { ...metadata, id: 20, number: 2, full: false };
    expect(orderedRuns([full, targeted, active], Date.parse(metadata.publishedAt))[0]).toBe(active);
    expect(
      orderedRuns([full, targeted, active], Date.parse(metadata.publishedAt) + 9 * 3_600_000)[0]
    ).toBe(full);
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
