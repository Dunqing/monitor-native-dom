// Copied into facebook/lexical at b753a6ad by the real-world harness. Runs only
// the "unit" project, which uses jsdom upstream; "unit-size" runs in node and
// the browser projects in Playwright.
import base from "./vitest.config.mts";

const unit = (base.test!.projects as any[]).find((project) => project?.test?.name === "unit");
unit.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;
unit.test.typecheck = { enabled: false };
// packages/lexical-y pins jsdom in docblocks, which would run jsdom under every
// label, and packages/lexical-devtools needs the tsconfig WXT generates in a
// postinstall step that --ignore-scripts skips. The CLI's --exclude does not
// reach projects, so they are left out here, as are the suite's excludedFiles,
// which the harness passes in NATIVE_DOM_REALWORLD_EXCLUDE.
unit.test.exclude = [
  ...unit.test.exclude,
  "packages/lexical-y/**",
  "packages/lexical-devtools/**",
  ...(JSON.parse(process.env.NATIVE_DOM_REALWORLD_EXCLUDE ?? "[]") as string[])
];

export default { ...base, test: { ...base.test, projects: [unit] } };
