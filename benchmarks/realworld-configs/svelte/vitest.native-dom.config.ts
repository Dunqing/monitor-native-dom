// Copied into sveltejs/svelte at a096d546 by the real-world harness. Upstream, the test
// files that need a DOM pick jsdom in a docblock and the rest run on node; the setup
// script turns those docblocks into a "native-dom-realworld: dom" marker, so the marked
// files run in the harness's environment and the rest stay on node. Left out, as
// Vitest's --exclude doesn't reach projects: runtime-xhtml, which pins its own
// jsdom-based environment in a docblock and would run jsdom under every label, and the
// runtime-browser tests, which drive Playwright's browsers rather than a DOM environment.
import { globSync, readFileSync } from "node:fs";

import base from "./vitest.config.js";

const environment = process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!;
const marker = /^\/\/ native-dom-realworld: dom$/m;
// With the suite's excludedFiles, which the harness passes in NATIVE_DOM_REALWORLD_EXCLUDE.
const leftOut = [
  "packages/svelte/tests/runtime-xhtml/test.ts",
  "packages/svelte/tests/runtime-browser/test.ts",
  "packages/svelte/tests/runtime-browser/initialization.test.ts",
  ...(JSON.parse(process.env.NATIVE_DOM_REALWORLD_EXCLUDE ?? "[]") as string[])
];
const isMarked = (file: string) => marker.test(readFileSync(file, "utf8"));

const projects = (base.test!.projects as any[]).flatMap((project) => {
  const include: string[] = project.test.include;
  const files = globSync(include, { exclude: project.test.exclude ?? [] });
  const domFiles = files.filter(isMarked);
  if (domFiles.length === 0) {
    return [{ ...project, test: { ...project.test, exclude: [...(project.test.exclude ?? []), ...leftOut] } }];
  }
  if (domFiles.length === files.length) {
    return [
      { ...project, test: { ...project.test, environment, exclude: [...(project.test.exclude ?? []), ...leftOut] } }
    ];
  }
  // The main project mixes both: split off its DOM files.
  return [
    {
      ...project,
      test: { ...project.test, exclude: [...(project.test.exclude ?? []), ...domFiles, ...leftOut] }
    },
    {
      ...project,
      test: { ...project.test, name: `${project.test.name}-dom`, include: domFiles, environment }
    }
  ];
});

export default { ...base, test: { ...base.test, projects } };
