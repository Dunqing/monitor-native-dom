// Copied into nuxt/ui at 657697d by the real-world harness. Runs only the
// "vue" project, which uses happy-dom upstream; the "nuxt" project uses
// @nuxt/test-utils' own environment.
import base from "./vitest.config";

const vue = (base.test!.projects as any[]).find((project) => project?.test?.name === "vue");
vue.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;

export default { ...base, test: { ...base.test, projects: [vue] } };
