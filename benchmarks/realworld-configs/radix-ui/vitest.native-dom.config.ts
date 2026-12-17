// Copied into radix-ui/primitives at 0c576f6a by the real-world harness. Runs only
// the "unit" project, which uses jsdom upstream; "rsc" runs in node.
import { configDefaults } from "vitest/config";

import base from "./vitest.config.mts";

const unit = (base.test!.projects as any[]).find((project) => project?.test?.name === "unit");
unit.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;
// The suite's excludedFiles: Vitest's --exclude doesn't reach projects, so the harness
// passes them in NATIVE_DOM_REALWORLD_EXCLUDE.
unit.test.exclude = [
  ...(unit.test.exclude ?? configDefaults.exclude),
  ...(JSON.parse(process.env.NATIVE_DOM_REALWORLD_EXCLUDE ?? "[]") as string[])
];

export default { ...base, test: { ...base.test, projects: [unit] } };
