import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Environment } from "vitest/runtime";
import { populateGlobal } from "vitest/runtime";
import { copyNodeGlobals } from "./vm-pool-globals.js";

// The runner sets this to "happy-dom" for suites that run their own happy-dom; loading the
// monitor's here would run a different version from the one the report names.
if (process.env.NATIVE_DOM_REALWORLD_ENVIRONMENT === "happy-dom") {
  throw new Error(
    "This suite runs its own happy-dom (ownHappyDom), but its command loads the harness's happy-dom environment"
  );
}

const require = createRequire(import.meta.url);
const happyDomEntry = pathToFileURL(require.resolve("happy-dom")).href;

export const environment: Environment = {
  name: "happy-dom-local",
  viteEnvironment: "client",
  // Vitest's vm pools (--pool=vmThreads) take the window as the test context.
  async setupVM(options) {
    const { Window } = (await import(
      /* @vite-ignore */ happyDomEntry
    )) as typeof import("happy-dom");
    const happyDOM = (options as { happyDOM?: HappyDomOptions }).happyDOM ?? {};
    let win: HappyDomWindow | undefined = new Window({
      ...happyDOM,
      console:
        typeof console !== "undefined" && globalThis.console ? globalThis.console : undefined,
      url: happyDOM.url || "http://localhost:3000",
      settings: { ...happyDOM.settings, disableErrorCapturing: true }
    }) as unknown as HappyDomWindow;
    win.Buffer = Buffer;
    if (typeof structuredClone !== "undefined" && !win.structuredClone) {
      win.structuredClone = structuredClone;
    }
    copyNodeGlobals(win);
    return {
      getVmContext() {
        return win as never;
      },
      async teardown() {
        if (win) {
          await teardownWindow(win);
        }
        win = undefined;
      }
    };
  },
  async setup(global, options) {
    const { GlobalWindow, Window } = (await import(
      /* @vite-ignore */ happyDomEntry
    )) as typeof import("happy-dom");
    const happyDOM = (options as { happyDOM?: HappyDomOptions }).happyDOM ?? {};
    const WindowConstructor = GlobalWindow || Window;
    const win = new WindowConstructor({
      ...happyDOM,
      console: typeof console !== "undefined" && global.console ? global.console : undefined,
      url: happyDOM.url || "http://localhost:3000",
      settings: {
        ...happyDOM.settings,
        disableErrorCapturing: true
      }
    }) as unknown as HappyDomWindow;

    win.Buffer = Buffer;
    if (typeof structuredClone !== "undefined" && !win.structuredClone) {
      win.structuredClone = structuredClone;
    }

    const { keys, originals } = populateGlobal(global, win, {
      bindFunctions: true,
      additionalKeys: [
        "Request",
        "Response",
        "MessagePort",
        "fetch",
        "Headers",
        "AbortController",
        "AbortSignal",
        "URL",
        "URLSearchParams",
        "FormData"
      ]
    });

    if (isMatchMediaDisabled()) {
      Object.defineProperty(win, "matchMedia", {
        configurable: true,
        writable: true,
        value: undefined
      });
      Object.defineProperty(global, "matchMedia", {
        configurable: true,
        writable: true,
        value: undefined
      });
    }

    return {
      async teardown(global) {
        await teardownWindow(win);
        for (const key of keys) {
          Reflect.deleteProperty(global, key);
        }
        for (const [key, value] of originals) {
          global[key] = value;
        }
      }
    };
  }
};

export default environment;

function isMatchMediaDisabled(): boolean {
  return /^(1|true|yes)$/i.test(process.env.NATIVE_DOM_HAPPY_DISABLE_MATCH_MEDIA ?? "");
}

async function teardownWindow(win: HappyDomWindow): Promise<void> {
  if (win.close && win.happyDOM?.abort) {
    await win.happyDOM.abort();
    win.close();
  } else {
    win.happyDOM?.cancelAsync?.();
  }
}

interface HappyDomOptions {
  url?: string;
  settings?: Record<string, unknown>;
  [key: string]: unknown;
}

interface HappyDomWindow extends Record<string, unknown> {
  Buffer?: typeof Buffer;
  structuredClone?: typeof structuredClone;
  close?: () => void;
  happyDOM?: {
    abort?: () => Promise<void> | void;
    cancelAsync?: () => void;
  };
}
