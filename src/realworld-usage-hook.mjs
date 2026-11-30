// Preload for API-usage runs of the real-world harness (research, off unless
// loaded): `--env NODE_OPTIONS=--import=<this file> --env NATIVE_DOM_USAGE_DIR=<dir>`.
// When a process loads @native-dom/runtime, a module load hook appends a call that
// hands the runtime's exports to realworld-usage-shim.mjs, which counts calls to the
// DOM, CSSOM and HTML APIs they define and writes the counts under the directory.
// Nothing else in the process changes, and processes that never load the runtime
// (pnpm, Vitest's main process) only pay for the hook.
import { registerHooks } from "node:module";

const directory = process.env.NATIVE_DOM_USAGE_DIR;
const shim = new URL("./realworld-usage-shim.mjs", import.meta.url).href;
const runtimeEntry = /\/@native-dom\/runtime\/dist\/index\.js$/;

if (directory) {
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (!runtimeEntry.test(url) || result.format !== "module") {
        return result;
      }
      const source = String(result.source);
      return {
        ...result,
        source: `${source}\nimport { instrumentRuntime as __ndUsage } from ${JSON.stringify(shim)};\nimport * as __ndUsageSelf from ${JSON.stringify(url)};\n__ndUsage(__ndUsageSelf);\n`
      };
    }
  });
}
