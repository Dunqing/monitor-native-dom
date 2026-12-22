import { expect, it } from "vitest";

const {
  verdict,
  verdictText,
  projectRows,
  referencesIn,
  headline,
  typicalText,
  machineText,
  failureGroups,
  failureSummary
} = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);

const measure = (wallMs: number, range: [number, number], passed = 10, peakPssMB = 100) => ({
  wallMs,
  wallRangeMs: range,
  peakPssMB,
  passed
});
const pair = (
  project: string,
  reference: string,
  native: object,
  other: object,
  reasons: string[] = [],
  extra: object = {}
) => ({
  group: "main",
  project,
  pool: "forks",
  reference,
  rounds: 5,
  native,
  other,
  reasons,
  invalidProfile: false,
  ...extra
});

// Shapes taken from the 2026-12-15 full-matrix run (#11).
const solidNative = measure(2517.7, [2488.7, 2625.1], 259, 517.9);
const svelteNative = measure(23210, [22920, 23500], 8453);
const rows = [
  pair(
    "tanstack-solid-query",
    "happy-dom",
    solidNative,
    measure(3244, [3045.4, 3275.4], 259, 492.3)
  ),
  pair("tanstack-solid-query", "jsdom", solidNative, measure(4470, [4260, 4610], 259)),
  pair("svelte", "happy-dom", svelteNative, measure(23110, [22820, 23410], 8450), [
    "warmup failed",
    "failed tests/run",
    "different tests"
  ]),
  pair("svelte", "jsdom", svelteNative, measure(27080, [26980, 27190], 8453)),
  pair(
    "react-hook-form",
    "happy-dom",
    measure(10250, [9920, 10350]),
    measure(10380, [10150, 10460])
  ),
  {
    ...pair(
      "bootstrap",
      "chromium",
      measure(13130, [12910, 13340]),
      measure(16600, [16410, 16790])
    ),
    group: "browser",
    pool: "threads"
  },
  {
    ...pair(
      "bootstrap",
      "chromium",
      measure(11700, [11500, 11900]),
      measure(16600, [16410, 16790])
    ),
    group: "browser",
    pool: "realmPool"
  }
];

it("puts native-dom and every reference for a project in one row", () => {
  const projects = projectRows(rows, "main");
  expect(projects.map(({ project }: { project: string }) => project)).toEqual([
    "tanstack-solid-query",
    "svelte",
    "react-hook-form"
  ]);
  expect(Object.keys(projects[0].pairs)).toEqual(["happy-dom", "jsdom"]);
  expect(referencesIn(projects)).toEqual(["happy-dom", "jsdom"]);
  expect(projectRows(rows, "browser")).toHaveLength(1);
  expect(projectRows(rows, "browser")[0].pool).toBe("threads");
  expect(projectRows(rows, "browser-realm")[0].pool).toBe("realmPool");
});

it("says who wins, and treats small or overlapping differences as even", () => {
  const [solidHappy, , , , rhf] = rows;
  expect(verdictText(verdict(solidHappy, "wallMs"), "happy-dom", "wallMs")).toBe(
    "happy-dom 1.29× slower"
  );
  expect(verdict(solidHappy, "peakPssMB").kind).toBe("loss");
  expect(verdictText(verdict(solidHappy, "peakPssMB"), "happy-dom", "peakPssMB")).toBe(
    "happy-dom 1.05× less memory"
  );
  expect(verdict(rhf, "wallMs").kind).toBe("even");
  const overlapping = pair("x", "jsdom", measure(100, [90, 130]), measure(120, [115, 125]));
  expect(verdict(overlapping, "wallMs")).toMatchObject({ kind: "even", overlap: true });
  expect(verdict(overlapping, "peakPssMB").kind).toBe("even");
});

it("flags non-comparable pairs with readable reasons instead of a ratio", () => {
  const result = verdict(rows[2], "wallMs");
  expect(result.kind).toBe("invalid");
  expect(result.ratio).toBeUndefined();
  expect(result.reasons).toEqual([
    "tests failed",
    "sides ran different tests (8,453 vs 8,450 passed)"
  ]);
  const profile = { ...rows[0], invalidProfile: true };
  expect(verdict(profile, "ownCostMs").kind).toBe("invalid");
  expect(verdict(profile, "wallMs").kind).toBe("win");
  expect(verdict(undefined, "wallMs").kind).toBe("missing");
});

it("summarizes only comparable pairs in the headline", () => {
  const projects = projectRows(rows, "main");
  const happy = headline(projects, "happy-dom", "wallMs");
  expect(happy).toMatchObject({ win: 1, even: 1, loss: 0, invalid: 1, comparable: 2 });
  expect(typicalText(happy.typical, "wallMs")).toMatch(/^typically 1\.1\d× faster$/);
  const jsdom = headline(projects, "jsdom", "wallMs");
  expect(jsdom).toMatchObject({ win: 2, comparable: 2, invalid: 0 });
  expect(typicalText(0.8, "wallMs")).toBe("typically 1.25× slower");
  expect(typicalText(1.02, "peakPssMB")).toBe("typically about even (1.02×)");
});

it("uses the feed's A/A tie and indicative flags when present", () => {
  const base = rows[0];
  // 1.29× but inside a wide A/A band: a tie, not a win.
  const tied = { ...base, tie: { wallMs: true, peakPssMB: false }, indicative: false };
  expect(verdict(tied, "wallMs")).toMatchObject({ kind: "even", noise: true });
  expect(verdictText(verdict(tied, "wallMs"), "happy-dom", "wallMs")).toBe(
    "Even: within noise (1.29×)"
  );
  // 1.01× outside a tight A/A band is a real, if small, difference.
  const rhf = { ...rows[4], tie: { wallMs: false }, indicative: true };
  expect(verdict(rhf, "wallMs")).toMatchObject({ kind: "win", indicative: true });
  // No noise estimate for DOM + setup: falls back to the 5% band.
  expect(verdict(tied, "ownCostMs").noise).toBeUndefined();
  const projects = projectRows([tied, rhf, { ...rows[1], indicative: true }], "main");
  expect(headline(projects, "happy-dom", "wallMs")).toMatchObject({
    win: 1,
    even: 1,
    indicative: 1
  });
});

it("separates matched and end-to-end realmPool rows", () => {
  const matched = { ...rows[0], group: "realm-matched", pool: "realmPool", endToEnd: false };
  const endToEnd = { ...rows[0], group: "realm", pool: "realmPool", endToEnd: true };
  const legacy = { ...rows[1], group: "realm", pool: "realmPool" };
  expect(projectRows([matched, endToEnd], "realm-matched")).toHaveLength(1);
  expect(projectRows([matched, endToEnd], "realm-matched")[0].endToEnd).toBe(false);
  // Runs published before the matched baseline still read as end-to-end.
  expect(projectRows([legacy], "realm")[0].endToEnd).toBe(true);
});

it("summarizes what every side left out, and shared reference versions", async () => {
  const { excludedText, sharedVersion } = await import(
    new URL("../dashboard/dashboard.js", import.meta.url).href
  );
  const left = excludedText({
    excludedFiles: 2,
    nativeDom: 5,
    byDom: { "happy-dom": 3, "happy-dom,jsdom": 1 },
    skipList: 4,
    runInPlace: 1
  });
  expect(left.short).toBe("13 tests + 2 files skipped on every DOM");
  expect(left.detail).toBe(
    "Skipped on every DOM: 5 native-dom fails, 3 happy-dom fails, 1 happy-dom + jsdom fails, 4 benchmark skip list, 2 files excluded, 1 known failures run in place"
  );
  expect(
    excludedText({ excludedFiles: 0, nativeDom: 0, byDom: {}, skipList: 0, runInPlace: 0 })
  ).toBeUndefined();
  const versioned = (version: string) => ({ pairs: { jsdom: { other: { domVersion: version } } } });
  expect(sharedVersion([versioned("29.1.1"), versioned("29.1.1")], "jsdom")).toBe("29.1.1");
  expect(sharedVersion([versioned("29.1.1"), versioned("29.0.0")], "jsdom")).toBeUndefined();
});

it("counts the tests native-dom fails once per project, against the tests that ran", async () => {
  const { leftOut, leftOutText } = await import(
    new URL("../dashboard/dashboard.js", import.meta.url).href
  );
  const nuxt = {
    ...pair("nuxt-ui", "happy-dom", { passed: 700 }, { passed: 740 }),
    excluded: { nativeDom: 250, byDom: { "happy-dom": 40, "native-dom,happy-dom": 10 } }
  };
  const vueuse = {
    ...pair("vueuse", "jsdom", { passed: 1000 }, { passed: 1000 }),
    excluded: { nativeDom: 5, byDom: {} }
  };
  const browser = { ...vueuse, group: "browser", excluded: undefined };
  const result = leftOut([nuxt, { ...nuxt, group: "realm" }, vueuse, browser]);
  expect(result).toMatchObject({ skipped: 265, ran: 2740 });
  expect(result.projects).toMatchObject([
    { project: "nuxt-ui", kind: "suite", skipped: 260, ran: 740, share: 0.26, large: true },
    { project: "vueuse", kind: "suite", skipped: 5, large: false },
    { project: "vueuse", kind: "browser", skipped: 0, large: false }
  ]);
  expect(leftOutText(result)).toBe(
    "Every DOM skips the 265 tests native-dom fails; about 2,740 ran. Largest shares skipped: nuxt-ui 26%."
  );
  expect(leftOutText(leftOut([]))).toBe("");
});

it("finds a project however its name is written", async () => {
  const { searchKey } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);
  expect(searchKey("tanstack-react-query")).toContain(searchKey(" React Query"));
  expect(searchKey("--")).toBe("");
});

it("links a project's CPU profiles only from its own run's downloads", async () => {
  const { profilesLink } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);
  const url = "https://github.com/Dunqing/monitor-native-dom/actions/runs/42/artifacts/7";
  const run = {
    id: 42,
    projects: [{ name: "svelte", kind: "suite", profiles: url }]
  };
  expect(profilesLink(run, { project: "svelte" }, "main")).toBe(url);
  expect(profilesLink(run, { project: "svelte" }, "realm-matched")).toBeUndefined();
  expect(profilesLink({ ...run, id: 43 }, { project: "svelte" }, "main")).toBeUndefined();
  const elsewhere = {
    ...run,
    projects: [{ ...run.projects[0], profiles: "https://example.com/x" }]
  };
  expect(profilesLink(elsewhere, { project: "svelte" }, "main")).toBeUndefined();
});

it("leads with the same test pool, then native-dom's default pool, then the isolation-off diagnostic", async () => {
  const { matrixGroups, cellStep } = await import(
    new URL("../dashboard/dashboard.js", import.meta.url).href
  );
  const e2e = { ...rows[0], group: "realm", pool: "realmPool" };
  const titles = (groups: { title: string; note?: string }[]) =>
    groups.map(({ title, note }) => `${title}${note ? ` (${note})` : ""}`);
  expect(titles(matrixGroups([...rows, e2e], "suite"))).toEqual([
    "Same test pool · wall time (the project's own pool)",
    "Same test pool · peak memory (the project's own pool)",
    "Same test pool · DOM + setup (the project's own pool)",
    "native-dom's default pool · wall time (realmPool)",
    "native-dom's default pool · peak memory (realmPool)",
    "native-dom's default pool · DOM + setup (realmPool)"
  ]);
  const matched = { ...rows[0], group: "realm-matched", pool: "realmPool" };
  expect(titles(matrixGroups([...rows, e2e, matched], "suite"))).toEqual([
    "Same test pool · wall time (the project's own pool)",
    "Same test pool · peak memory (the project's own pool)",
    "Same test pool · DOM + setup (the project's own pool)",
    "native-dom's default pool · wall time (realmPool)",
    "native-dom's default pool · peak memory (realmPool)",
    "native-dom's default pool · DOM + setup (realmPool)",
    "realmPool vs isolation off · wall time (cost of isolation)",
    "realmPool vs isolation off · peak memory (cost of isolation)"
  ]);
  expect(titles(matrixGroups(rows, "browser"))).toEqual([
    "Same test pool · wall time (the project's own pool)",
    "Same test pool · peak memory (the project's own pool)",
    "native-dom's default pool · wall time (realmPool)",
    "native-dom's default pool · peak memory (realmPool)"
  ]);
  expect([1.1, 1 / 1.3, 1.6, 2.5, 1 / 4].map(cellStep)).toEqual([1, 2, 3, 4, 5]);
});

it("shows one metric at a time, chosen by ?metric= in the URL", async () => {
  const { matrixGroups, metricFromUrl } = await import(
    new URL("../dashboard/dashboard.js", import.meta.url).href
  );
  const e2e = { ...rows[0], group: "realm", pool: "realmPool" };
  const titles = (groups: { title: string }[]) => groups.map(({ title }) => title);
  expect(titles(matrixGroups([...rows, e2e], "suite", "wallMs"))).toEqual([
    "Same test pool · wall time",
    "native-dom's default pool · wall time"
  ]);
  expect(titles(matrixGroups([...rows, e2e], "suite", "peakPssMB"))).toEqual([
    "Same test pool · peak memory",
    "native-dom's default pool · peak memory"
  ]);
  expect(titles(matrixGroups(rows, "browser", "ownCostMs"))).toEqual([]);
  const page = "https://example.test/?run=3";
  expect(metricFromUrl(page)).toBe("wallMs");
  expect(metricFromUrl(`${page}&metric=memory`)).toBe("peakPssMB");
  expect(metricFromUrl(`${page}&metric=dom-setup`)).toBe("ownCostMs");
  expect(metricFromUrl(`${page}&metric=toString`)).toBe("wallMs");
});

it("summarizes wall time in plain sentences, leaving out a reference with nothing comparable", async () => {
  const { summaryText } = await import(new URL("../dashboard/dashboard.js", import.meta.url).href);
  const realm = rows.map((row) => ({ ...row, group: "realm", pool: "realmPool" }));
  const text = summaryText([...rows, ...realm]);
  expect(text).toMatch(
    /^With every DOM on the project's own pool, native-dom is faster than happy-dom on \d+ of \d+ comparable projects \(typically .*\), and faster than jsdom on \d+ of \d+ \(typically .*\)\. With native-dom on realmPool/
  );
  const jsdomOnly = summaryText(rows.filter((row) => row.reference === "jsdom"));
  expect(jsdomOnly).toMatch(
    /^With every DOM on the project's own pool, native-dom is faster than jsdom on \d+ of \d+ comparable projects \(typically .*\)\.$/
  );
  expect(summaryText([])).toBe("");
});

it("names the machine a project ran on, and each part's when they differ", () => {
  const epyc = { cpu: "AMD EPYC 7763 64-Core Processor", cores: 4, memoryGB: 16 };
  const other = { cpu: "AMD EPYC 9V74 80-Core Processor", cores: 4, memoryGB: 16 };
  expect(machineText({ machine: epyc })).toBe("Ran on AMD EPYC 7763 64-Core Processor ×4, 16 GB");
  expect(machineText({ partMachines: [epyc, epyc] })).toBe(
    "Ran on AMD EPYC 7763 64-Core Processor ×4, 16 GB"
  );
  expect(machineText({ partMachines: [epyc, other, epyc] })).toBe(
    "Parts ran on different machines: AMD EPYC 7763 64-Core Processor ×4, 16 GB; AMD EPYC 9V74 80-Core Processor ×4, 16 GB"
  );
  expect(machineText({})).toBeUndefined();
});

it("lists a run's recorded failures by project and counts them", () => {
  const failure = (test: string, side = "native-dom, project pool") => ({
    side,
    test,
    runs: 1,
    of: 3
  });
  const groups = failureGroups({
    projects: [
      { name: "nuxt-ui", kind: "suite", failures: [failure("Unhandled ReferenceError in a.ts")] },
      { name: "vueuse", kind: "suite" },
      {
        name: "bits-ui",
        kind: "browser",
        failures: [failure("a > b", "Chromium"), failure("a > c", "Chromium")]
      }
    ]
  });
  expect(groups.map(({ project }: { project: string }) => project)).toEqual([
    "nuxt-ui",
    "bits-ui (browser)"
  ]);
  expect(failureSummary(groups)).toBe(
    "3 test failures in runs that still counted: 1 in native-dom, 2 in Chromium"
  );
  expect(failureSummary(failureGroups({ projects: [] }))).toBe("");
  expect(failureSummary(groups.slice(1))).toBe(
    "2 test failures in runs that still counted: none in native-dom, 2 in Chromium"
  );
  expect(failureSummary(groups.slice(0, 1))).toBe(
    "1 test failure in runs that still counted: 1 in native-dom"
  );
});
