import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Environment } from "vitest/runtime";
import { populateGlobal } from "vitest/runtime";

const require = createRequire(import.meta.url);
const happyDomEntry = pathToFileURL(require.resolve("happy-dom")).href;

type CompatEnvironment = Environment & { transformMode: "web" };

export const environment: CompatEnvironment = {
  name: "happy-dom-local",
  viteEnvironment: "client",
  transformMode: "web",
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
