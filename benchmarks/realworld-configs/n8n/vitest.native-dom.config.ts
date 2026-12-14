// Copied into n8n's packages/frontend/editor-ui at 0aa1436b by the real-world harness. The same
// config as upstream's, except on Vitest's vm pools (below).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { Plugin } from "vite";

import base from "./vitest.config.mts";

// n8n's shared frontend setup (@n8n/vitest-config/setup/frontend) adds a process
// unhandledRejection listener that drops Vue style modules' EnvironmentTeardownError. It runs
// once per test file and never removes the listener, which points to its file's vm context. A
// vm-pool worker runs many files on one process, so every finished file stays alive and the run
// runs out of memory on every DOM. On vm pools only, the listener is left out and the same filter
// runs in Vitest's root onUnhandledError instead, which sees the serialized error. Other pools
// give each file its own worker as upstream does, so they keep the listener.
const vmPool = process.env.ND_COMPARE_POOL === "realm" || process.argv.some((arg) => /^--pool=vm/.test(arg));
const listener = /process\.on\(\s*["']unhandledRejection["']/;

const dropSetupListener: Plugin = {
  name: "native-dom-realworld:n8n-setup-listener",
  enforce: "pre",
  transform(code, id) {
    if (!/@n8n\/vitest-config\/(dist\/)?setup\/frontend\.[jt]s$/.test(id.split("?")[0])) return;
    // Fails loudly if a newer pin moves the listener, rather than leaking again.
    if (!listener.test(code)) throw new Error(`no unhandledRejection listener in ${id}`);
    return code.replace(listener, (call) => call.replace("process.on", "(() => {})"));
  }
};

// sanitize-html, which the design system imports, is CommonJS and require()s the ES-module-only
// htmlparser2. Node allows that, but the vm pools' module loader doesn't, so on a vm pool most
// files fail at load. On vm pools the design system's import resolves to sanitize-html bundled
// with its dependencies into one ES module, so each test file evaluates its own copy as on other
// pools. Vite's Rolldown builds it each time the config loads (about 0.2 s) into a file named by
// its content. Vitest's dependency optimizer, which element-web's config uses, loads it too, but
// gives files that import Pinia both directly and through @pinia/testing two copies of Pinia.
const designSystem = join(import.meta.dirname, "..", "@n8n", "design-system", "package.json");

async function bundledSanitizeHtml(entry: string): Promise<string> {
  const require = createRequire(import.meta.url);
  const rolldown = (await import(
    pathToFileURL(createRequire(require.resolve("vite")).resolve("rolldown")).href
  )) as typeof import("rolldown");
  const input = "\0sanitize-html-entry";
  const build = await rolldown.rolldown({
    input,
    platform: "node",
    logLevel: "silent",
    plugins: [
      {
        name: "sanitize-html-entry",
        resolveId: (id) => (id === input ? id : undefined),
        load: (id) =>
          id === input
            ? [
                `import sanitize from ${JSON.stringify(entry)};`,
                "export default sanitize;",
                "export const { defaults, simpleTransform } = sanitize;"
              ].join("\n")
            : undefined
      }
    ]
  });
  let output;
  try {
    ({ output } = await build.generate({ format: "esm" }));
  } finally {
    await build.close();
  }
  // Only the one chunk is written; a dynamic import in a dependency would split the bundle.
  if (output.length !== 1) throw new Error(`sanitize-html bundled into ${output.length} chunks`);
  const code = output[0].code;
  const hash = createHash("sha256").update(code).digest("hex").slice(0, 16);
  const directory = join(import.meta.dirname, "node_modules", ".cache", "native-dom-realworld");
  const bundle = join(directory, `sanitize-html-${hash}.mjs`);
  if (!existsSync(bundle)) {
    mkdirSync(directory, { recursive: true });
    const temporary = `${bundle}.${process.pid}`;
    writeFileSync(temporary, code);
    renameSync(temporary, bundle);
  }
  return bundle;
}

const sanitizeHtmlEntry = vmPool
  ? realpathSync(createRequire(designSystem).resolve("sanitize-html"))
  : undefined;
const sanitizeHtml = sanitizeHtmlEntry ? await bundledSanitizeHtml(sanitizeHtmlEntry) : undefined;
function realpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

const bundleSanitizeHtml: Plugin = {
  name: "native-dom-realworld:n8n-sanitize-html",
  enforce: "pre",
  async resolveId(source, importer) {
    if (source !== "sanitize-html") return;
    // Only importers that would get the design system's copy.
    const resolved = await this.resolve(source, importer, { skipSelf: true });
    if (resolved && realpath(resolved.id.split("?")[0]) === sanitizeHtmlEntry) return sanitizeHtml;
  }
};

export default vmPool
  ? {
      ...base,
      plugins: [...(base.plugins ?? []), dropSetupListener, bundleSanitizeHtml],
      test: {
        ...base.test,
        onUnhandledError(error: { type?: string; name?: string; message?: string }) {
          if (
            error.type === "Unhandled Rejection" &&
            error.name === "EnvironmentTeardownError" &&
            typeof error.message === "string" &&
            /\?vue&type=style.*lang(\.module)?\.scss/.test(error.message)
          ) {
            return false;
          }
        }
      }
    }
  : base;
