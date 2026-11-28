// Copied into ariakit/ariakit at 5ad09adb by the real-world harness. Runs the
// "dom", "react" and "solid" projects, which use happy-dom upstream; the
// "node" project loads no DOM.
import base from "./vitest.config";

const projects = (base.test!.projects as any[]).filter((project) =>
  ["dom", "react", "solid"].includes(project?.test?.name)
);
for (const project of projects) {
  project.test.environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;
  // *.jsdom.test files pin jsdom in a docblock, which would run jsdom under
  // every label. The CLI's --exclude does not reach projects.
  project.test.exclude = [...(project.test.exclude ?? []), "**/*.jsdom.test.{ts,tsx}"];
}

export default { ...base, test: { ...base.test, projects } };
