// Copied into n8n's packages/frontend/editor-ui at 0aa1436b by the real-world harness. The same
// config as upstream's, except on Vitest's vm pools (below).
import type { Plugin } from "vite";

import base from "./vitest.config.mts";

// n8n's shared frontend setup (@n8n/vitest-config/setup/frontend) adds a process
// unhandledRejection listener that drops Vue style modules' EnvironmentTeardownError. It runs
// once per test file and never removes the listener, which points to its file's vm context. A
// vm-pool worker runs many files on one process, so every finished file stays alive and the run
// runs out of memory on every DOM. On vm pools only, the listener is left out and the same filter
// runs in Vitest's root onUnhandledError instead, which sees the serialized error. Other pools
// give each file its own worker as upstream does, so they keep the listener.
const vmPool = process.argv.some((arg) => /^--pool=vm/.test(arg));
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

export default vmPool
  ? {
      ...base,
      plugins: [...(base.plugins ?? []), dropSetupListener],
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
