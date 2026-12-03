// t58: in-process versions of Vuetify's custom browser commands
// (packages/vuetify/test/setup/browser-commands.ts) for @native-dom/vitest/browser, registered
// with its registerCommands(). The research shim's vuetify-commands.ts, with the shim's layout-off
// paths removed (the package always lays out).
import { __INTERNAL } from "vitest/internal/browser";
// @ts-ignore installed outside the checkout; resolved through the package's exports
import {
  cdpSession,
  clickAtPoint,
  hitsElement,
  nativeWindowApi,
  NeedsBrowserError,
  pointAt,
  realSetTimeout,
  registerCommands,
  resolveSelector
} from "@native-dom/vitest/browser/commands";

const happyDOMSettings = () => nativeWindowApi()?.settings;

const w = globalThis as any;

// Approximates Playwright's trial click (visible, enabled, receives events)
// without layout: connected, not display:none / visibility:hidden on itself
// or an ancestor, no pointer-events:none, not inert, not disabled.
function approxClickable(el: Element): boolean {
  if (!el.isConnected) return false;
  if ((el as any).disabled) return false;
  for (let n: Element | null = el; n; n = n.parentElement) {
    const s = w.getComputedStyle(n);
    if (s.display === "none") return false;
    if (n.hasAttribute("inert")) return false;
    if (n === el && (s.visibility === "hidden" || s.visibility === "collapse")) return false;
    if (s.pointerEvents === "none") return false;
  }
  return true;
}

/** The longest duration + delay, in ms, of comma-separated CSS time lists. */
function maxTime(durations: string, delays: string): number {
  const parse = (v: string) => (v.trim().endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000) || 0;
  const d = (durations || "0s").split(",").map(parse);
  const l = (delays || "0s").split(",").map(parse);
  return Math.max(0, ...d.map((v, i) => v + (l[i % l.length] ?? 0)));
}

const locks = new Map<number, PromiseWithResolvers<void>>();
let lockCount = 0;
let lastLock: Promise<void> = Promise.resolve();

registerCommands({
  async drag(start: [number, number], ...moves: number[][]) {
    // Vuetify's command, through the package's in-process CDP session.
    const touch = (type: string, x: number, y: number) =>
      cdpSession.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x, y }] });
    await touch("touchStart", start[0], start[1]);
    await touch("touchMove", start[0], start[1]);
    for (const move of moves) await touch("touchMove", move[0], move[1]);
    await touch("touchEnd", moves.at(-1)![0], moves.at(-1)![1]);
  },
  async click(...args: [string] | [number, number]) {
    if (args.length === 1) {
      const point = pointAt(resolveSelector(args[0]));
      if (!point) throw new NeedsBrowserError("commands.click on an element without a box");
      await clickAtPoint(point.coords.clientX, point.coords.clientY);
      return;
    }
    await clickAtPoint(args[0], args[1]);
  },
  async waitStable(selector?: string) {
    // Vuetify's command waits (up to 1 s) until the box of each element the selector
    // matches stops moving for two frames. Nothing animates here, but transition and
    // animation timers (Vue's <Transition> ends on them) still run. Only the element's
    // own transitions or an ancestor's move its box, so wait out the longest of those,
    // then a frame. Descendants' transitions (a button's hover shadow) do not count.
    let longest = 0;
    try {
      const elements: Element[] = selector ? (__INTERNAL as any)._createLocator(selector).elements() : [];
      const seen = new Set<Element>();
      for (const match of elements) {
        for (let el: Element | null = match; el && !seen.has(el); el = el.parentElement) {
          seen.add(el);
          const s = w.getComputedStyle(el);
          longest = Math.max(
            longest,
            maxTime(s.transitionDuration, s.transitionDelay),
            maxTime(s.animationDuration, s.animationDelay)
          );
        }
      }
    } catch {
      // A selector that matches nothing settles at once, as in the browser.
    }
    if (longest > 0) await new Promise((r) => realSetTimeout(r, Math.min(longest, 1000) + 20));
    await new Promise((r) => w.requestAnimationFrame(() => r(undefined)));
  },
  waitForClickable() {},
  async isClickable(selector: string, timeout = 300) {
    // Vuetify's command is a Playwright trial click: it retries, until `timeout`, until
    // the element is visible, enabled and receives events at its center, hit-testing
    // as Playwright does.
    // Counted in real-time steps: a test's fake timers may freeze performance.now().
    for (let attempt = Math.ceil(timeout / 20); ; attempt--) {
      try {
        const el = resolveSelector(selector);
        if (approxClickable(el)) {
          const point = pointAt(el);
          if (point && hitsElement(el, point.target)) return true;
        }
      } catch {
        // Not attached yet.
      }
      if (attempt <= 0) return false;
      await new Promise((r) => realSetTimeout(r, 20));
    }
  },
  setFocusEmulationEnabled() {},
  setFocusEmulationDisabled() {},
  setReduceMotionEnabled() {
    const settings = happyDOMSettings();
    if (settings) {
      settings.device = { ...(settings.device ?? {}), prefersReducedMotion: "reduce" };
    }
  },
  setReduceMotionDisabled() {
    const settings = happyDOMSettings();
    if (settings) {
      settings.device = { ...(settings.device ?? {}), prefersReducedMotion: "no-preference" };
    }
  },
  abortAfter() {},
  clearAbortTimeout() {},
  async getLock() {
    const previous = lastLock;
    const lock = Promise.withResolvers<void>();
    const id = lockCount++;
    locks.set(id, lock);
    lastLock = lock.promise;
    await previous;
    return id;
  },
  releaseLock(id: number) {
    locks.get(id)?.resolve();
  }
});
