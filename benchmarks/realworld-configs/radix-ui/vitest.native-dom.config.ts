// Copied into radix-ui/primitives at 0c576f6a by the real-world harness. Runs only
// the "unit" project, which uses jsdom upstream; "rsc" runs in node.
import base from "./vitest.config.mts";

const unit = (base.test!.projects as any[]).find((project) => project?.test?.name === "unit");
unit.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;

export default { ...base, test: { ...base.test, projects: [unit] } };
