// Copied into vueuse/vueuse at 6680e578 by the real-world harness. Runs only
// the "unit" project, which uses jsdom upstream; the other projects run in
// node or in Playwright.
import base from "./vitest.config";

const unit = (base.test!.projects as any[]).find((project) => project?.test?.name === "unit");
unit.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;

export default { ...base, test: { ...base.test, projects: [unit] } };
