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
});
