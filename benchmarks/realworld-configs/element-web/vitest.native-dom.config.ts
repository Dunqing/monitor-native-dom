// Copied into element-hq/element-web's apps/web at 2673d3f7 by the real-world harness.
// Runs only the "unit" project (the "browser" project runs in Playwright). Upstream, the
// project's environment is node and each DOM test file picks happy-dom in a docblock;
// the install script turns those docblocks into a "native-dom-realworld: dom" marker, so
// the marked files run in the harness's environment and the rest stay on node. The two
// files that pin jsdom in a docblock are left out: they would run jsdom under every label,
// and Vitest's --exclude doesn't reach projects.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import base from "./vitest.config";

const unit = (base.test!.projects as any[]).find((project) => project?.test?.name === "unit");
const files = globSync(unit.test.include, { cwd: import.meta.dirname }).map((file) => ({
  file,
  source: readFileSync(join(import.meta.dirname, file), "utf8")
}));
// Files left out under one environment, as excludedFiles' doms does for other suites.
const excludedByDom: Record<string, string[]> = {
  // Under jsdom its emoji test loops until React's update-depth limit, and a dispatch
  // after teardown then calls process.exit, which ends the whole run.
  jsdom: ["src/components/views/rooms/wysiwyg_composer/EditWysiwygComposer.test.tsx"]
};
const excluded = excludedByDom[process.env.NATIVE_DOM_REALWORLD_DOM ?? ""] ?? [];
const domFiles = files
  .filter(({ file }) => !excluded.includes(file))
  .filter(({ source }) => /^\/\/ native-dom-realworld: dom$/m.test(source))
  .map(({ file }) => file);
const nodeFiles = files
  .filter(({ source }) => !/^\/\/ (native-dom-realworld: dom|@vitest-environment \S)/m.test(source))
  .map(({ file }) => file);
const url = "http://localhost/";

const project = (name: string, include: string[], environment: string) => ({
  ...unit,
  test: {
    ...unit.test,
    name,
    include,
    environment,
    environmentOptions: {
      ...unit.test.environmentOptions,
      nativeDom: { url }
    }
  }
});

// html-react-parser and sanitize-html are CommonJS and require() the ES-module-only
// domhandler and htmlparser2, which Node allows but the vm pools' module loader doesn't,
// so on a vm pool every file fails at load. Inlining domhandler, as Vitest's error
// suggests, doesn't help: the require() comes from an externalized package. Pre-bundling
// the two packages turns them into ES modules, with React left external. postcss, which
// sanitize-html requires, stays external too: bundled for the client environment, it
// gets browser stubs for path and fs and warns on every file. Only on vm pools, so the
// other pools load them as upstream does.
const vmPool = process.env.ND_COMPARE_POOL === "realm" || process.argv.some((arg) => /^--pool=vm/.test(arg));
const bundled = { enabled: true, include: ["html-react-parser", "sanitize-html"] };
const optimizer = { client: { ...bundled, exclude: ["postcss"] }, ssr: bundled };

export default {
  ...base,
  test: {
    ...base.test,
    ...(vmPool && { deps: { ...base.test!.deps, optimizer } }),
    projects: [
      project("unit", domFiles, process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT!),
      project("unit-node", nodeFiles, "node")
    ]
  }
};
