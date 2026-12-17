// Copied into vueuse/vueuse at 6680e578 by the real-world harness. Runs only
// the "unit" project, which uses jsdom upstream; the other projects run in
// node or in Playwright.
import base from "./vitest.config";

const unit = (base.test!.projects as any[]).find((project) => project?.test?.name === "unit");
unit.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;
// Left out in every environment: it redefines window.location while it collects its tests,
// which throws in native-dom, where location is unforgeable as in Chromium. Vitest's
// --exclude doesn't reach projects, so the harness's excludedFiles can't do this.
// The suite's excludedFiles, which the harness passes in NATIVE_DOM_REALWORLD_EXCLUDE, are
// left out here too.
unit.test.exclude = [
  ...unit.test.exclude,
  "packages/core/useUrlSearchParams/index.test.ts",
  ...(JSON.parse(process.env.NATIVE_DOM_REALWORLD_EXCLUDE ?? "[]") as string[])
];

export default { ...base, test: { ...base.test, projects: [unit] } };
