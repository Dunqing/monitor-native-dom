// Copied into nuxt/ui at 657697d by the real-world harness. Runs only the
// "vue" project, which uses happy-dom upstream; the "nuxt" project uses
// @nuxt/test-utils' own environment.
import { relative } from "node:path";

import { configDefaults } from "vitest/config";

import base from "./vitest.config";

const vue = (base.test!.projects as any[]).find((project) => project?.test?.name === "vue");
vue.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;
// The suite's excludedFiles, which the harness passes in NATIVE_DOM_REALWORLD_EXCLUDE: the
// project's dir is ./test and Vitest matches exclude globs from there, so --exclude's
// "test/utils/index.spec.ts" would never match. Rebased here; the project sets no exclude
// of its own, so Vitest's defaults come first.
// A glob that doesn't start in the dir, such as "**/x.spec.ts", is kept as it is.
const excluded = JSON.parse(process.env.NATIVE_DOM_REALWORLD_EXCLUDE ?? "[]") as string[];
const dir = relative(".", vue.test.dir ?? ".");
vue.test.exclude = [
  ...(vue.test.exclude ?? configDefaults.exclude),
  ...excluded.map((glob) => (dir && glob.startsWith(`${dir}/`) ? glob.slice(dir.length + 1) : glob))
];

export default { ...base, test: { ...base.test, projects: [vue] } };
