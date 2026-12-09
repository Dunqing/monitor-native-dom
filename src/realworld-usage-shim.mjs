// Counts the DOM, CSSOM and HTML APIs a real-world suite calls on native-dom
// (research; loaded only by realworld-usage-hook.mjs). Every method and accessor on
// the prototypes of the runtime's exported classes, and of the interfaces a window
// exposes, is wrapped with a counter. Per process it records, for each member:
// calls, calls made while no other wrapped member was running ("top": calls from
// outside the runtime, though callbacks the runtime runs, such as event listeners,
// count as nested), the number of windows (about one per test file) that used it,
// and the exceptions it threw. Arguments are kept for a few members (selectors,
// event types, tag names, style properties, media queries). Counts are written to
// NATIVE_DOM_USAGE_DIR as the process goes, as forked workers don't fire `exit`.
import { writeFileSync, readFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setInterval } from "node:timers";
import { threadId } from "node:worker_threads";

const directory = process.env.NATIVE_DOM_USAGE_DIR;
const keys = [];
const calls = [];
const top = [];
const windows = [];
const lastWindow = [];
const errors = new Map();
const argCounts = new Map();
const instrumented = new WeakSet();
// The host's built-in prototypes (Array, Map, RegExp, typed arrays, ...), which
// runtime classes extend or reach through their chains: left alone.
const hostPrototypes = new WeakSet();
for (const name of Object.getOwnPropertyNames(globalThis)) {
  let value;
  try {
    value = globalThis[name];
  } catch {
    continue;
  }
  for (
    let prototype = typeof value === "function" ? value.prototype : undefined;
    prototype && typeof prototype === "object";
    prototype = Object.getPrototypeOf(prototype)
  ) {
    hostPrototypes.add(prototype);
  }
}
const maxArgs = 400;
let depth = 0;
let windowEpoch = 0;
let currentWindow;
let dirty = false;
let windowConstructor;
// Lookups that miss on runtime objects, for members Chromium has: with
// NATIVE_DOM_USAGE_CHROMIUM naming a JSON of Chromium's interfaces and members
// (research data chromium-members.json), a Proxy at the top of each runtime
// prototype chain sees every lookup that reaches Object.prototype and counts the
// ones Chromium would have answered. It returns what Object.prototype returns, so
// lookups, `in` checks and feature detection behave as before.
const misses = new Map();
const chromiumChains = new Map();
let chromiumUnion;
let probing = false;
const chromiumFile = process.env.NATIVE_DOM_USAGE_CHROMIUM;
if (chromiumFile) {
  const { interfaces } = JSON.parse(readFileSync(chromiumFile, "utf8"));
  chromiumUnion = new Set();
  // ECMAScript built-ins (Promise's then/catch, Array's members) aren't DOM API.
  const builtin =
    /^(Object|Function|Array|Number|Boolean|String|Symbol|Date|Promise|RegExp|\w*Error|Map|Set|WeakMap|WeakSet|WeakRef|FinalizationRegistry|Proxy|ArrayBuffer|SharedArrayBuffer|DataView|\w+Array|BigInt|Iterator|AsyncIterator|AggregateError|DisposableStack|AsyncDisposableStack)$/;
  for (const name of Object.keys(interfaces)) {
    if (builtin.test(name)) continue;
    const chain = new Set();
    for (
      let current = name;
      current && interfaces[current] && !builtin.test(current);
      current = interfaces[current].parent
    ) {
      for (const member of interfaces[current].members) chain.add(member);
    }
    chromiumChains.set(name, chain);
    for (const member of interfaces[name].members) chromiumUnion.add(member);
  }
}

function recordMiss(receiver, key) {
  if (typeof key !== "string" || probing || key in Object.prototype || !chromiumUnion.has(key))
    return;
  probing = true;
  let name = "?";
  try {
    name = receiver?.constructor?.name ?? "?";
  } catch {}
  probing = false;
  const chain = chromiumChains.get(name);
  if (chain && !chain.has(key)) return;
  const label = receiver === undefined ? `(in).${key}` : `${chain ? name : `?${name}`}.${key}`;
  misses.set(label, (misses.get(label) ?? 0) + 1);
  dirty = true;
}

const missProxy = chromiumFile
  ? new Proxy(Object.prototype, {
      get(target, key, receiver) {
        recordMiss(receiver, key);
        return Reflect.get(target, key, receiver);
      },
      has(target, key) {
        recordMiss(undefined, key);
        return Reflect.has(target, key);
      }
    })
  : undefined;
const probedRoots = new WeakSet();

function probeRoot(prototype) {
  if (!missProxy || probedRoots.has(prototype)) return;
  probedRoots.add(prototype);
  try {
    Object.setPrototypeOf(prototype, missProxy);
  } catch {}
}
let started = false;

// Members whose first argument is worth keeping, by member name.
const argMembers = new Set([
  "querySelector",
  "querySelectorAll",
  "matches",
  "closest",
  "webkitMatchesSelector",
  "addEventListener",
  "removeEventListener",
  "createElement",
  "createElementNS",
  "createEvent",
  "getPropertyValue",
  "setProperty",
  "removeProperty",
  "getComputedStyle",
  "matchMedia",
  "supports",
  "getAttribute",
  "setAttribute",
  "hasAttribute",
  "removeAttribute",
  "toggleAttribute",
  "execCommand",
  "queryCommandSupported",
  "getContext",
  "insertRule",
  "attachInternals",
  "define",
  "animate",
  "focus",
  "scrollIntoView",
  "scrollTo",
  "scroll",
  "elementFromPoint",
  "elementsFromPoint"
]);

function argLabel(name, args) {
  if (name === "focus" || name === "scrollIntoView" || name === "scrollTo" || name === "scroll") {
    const value = args[0];
    return value === undefined
      ? "(none)"
      : typeof value === "object" && value
        ? JSON.stringify(value)
        : String(value);
  }
  if (name === "elementFromPoint" || name === "elementsFromPoint") {
    return `${args[0]},${args[1]}`;
  }
  if (name === "getComputedStyle") {
    return args[1] === undefined || args[1] === null ? "(no pseudo)" : String(args[1]);
  }
  if (name === "createElementNS") {
    return `${args[0]} ${args[1]}`;
  }
  if (name === "animate") {
    return Array.isArray(args[0]) ? "keyframes[]" : typeof args[0];
  }
  const value = args[0];
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === "object") {
    // dispatchEvent-like calls never get here; a selector or name object is rare.
    return `[${typeof value}]`;
  }
  return String(value).slice(0, 200);
}

function recordArg(key, label) {
  let byLabel = argCounts.get(key);
  if (!byLabel) {
    byLabel = new Map();
    argCounts.set(key, byLabel);
  }
  const count = byLabel.get(label);
  if (count !== undefined) {
    byLabel.set(label, count + 1);
  } else if (byLabel.size < maxArgs) {
    byLabel.set(label, 1);
  } else {
    byLabel.set("(other)", (byLabel.get("(other)") ?? 0) + 1);
  }
}

function recordError(key, error) {
  let entry = errors.get(key);
  if (!entry) {
    entry = { count: 0, messages: new Map() };
    errors.set(key, entry);
  }
  entry.count++;
  const message = `${error?.name ?? typeof error}: ${String(error?.message ?? error).slice(0, 200)}`;
  if (entry.messages.has(message)) {
    entry.messages.set(message, entry.messages.get(message) + 1);
  } else if (entry.messages.size < 8) {
    entry.messages.set(message, 1);
  }
}

function noteWindow() {
  const window = globalThis.window;
  if (window !== currentWindow) {
    currentWindow = window;
    windowEpoch++;
    if (
      window &&
      typeof window === "object" &&
      windowConstructor &&
      window instanceof windowConstructor
    ) {
      instrumentWindow(window);
    }
  }
}

function hit(id) {
  noteWindow();
  calls[id]++;
  if (depth === 0) {
    top[id]++;
  }
  if (lastWindow[id] !== windowEpoch) {
    lastWindow[id] = windowEpoch;
    windows[id]++;
  }
  dirty = true;
}

function register(key) {
  const id = keys.length;
  keys.push(key);
  calls.push(0);
  top.push(0);
  windows.push(0);
  lastWindow.push(0);
  return id;
}

function wrapFunction(original, key, member) {
  const id = register(key);
  const keepArgs = argMembers.has(member);
  const isDispatch = member === "dispatchEvent";
  const wrapped = function (...args) {
    hit(id);
    if (keepArgs) {
      recordArg(key, argLabel(member, args));
    } else if (isDispatch && args[0] && typeof args[0] === "object") {
      recordArg(key, `${args[0].constructor?.name ?? "?"}:${args[0].type}`);
    }
    depth++;
    try {
      return new.target
        ? Reflect.construct(original, args, new.target)
        : Reflect.apply(original, this, args);
    } catch (error) {
      recordError(key, error);
      throw error;
    } finally {
      depth--;
    }
  };
  Object.defineProperty(wrapped, "name", { value: original.name, configurable: true });
  Object.defineProperty(wrapped, "length", { value: original.length, configurable: true });
  return wrapped;
}

function wrapAccessor(original, key) {
  const id = register(key);
  return function (...args) {
    hit(id);
    depth++;
    try {
      return Reflect.apply(original, this, args);
    } catch (error) {
      recordError(key, error);
      throw error;
    } finally {
      depth--;
    }
  };
}

function instrumentPrototype(name, prototype) {
  if (!prototype || instrumented.has(prototype) || hostPrototypes.has(prototype)) {
    return;
  }
  instrumented.add(prototype);
  for (const member of Reflect.ownKeys(prototype)) {
    // Underscored members are the runtime's internals, not API.
    if (member === "constructor" || typeof member === "symbol" || member.startsWith("_")) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(prototype, member);
    if (!descriptor?.configurable) {
      continue;
    }
    const key = `${name}.${member}`;
    if (typeof descriptor.value === "function") {
      descriptor.value = wrapFunction(descriptor.value, key, member);
    } else if (descriptor.get || descriptor.set) {
      if (descriptor.get) descriptor.get = wrapAccessor(descriptor.get, `${key}:get`);
      if (descriptor.set) descriptor.set = wrapAccessor(descriptor.set, `${key}:set`);
    } else {
      continue;
    }
    try {
      Object.defineProperty(prototype, member, descriptor);
    } catch {
      // A frozen or exotic prototype keeps its member uncounted.
    }
  }
}

function isInterface(value) {
  return typeof value === "function" && value.prototype && typeof value.prototype === "object";
}

function instrumentClass(name, value) {
  for (
    let prototype = value.prototype;
    prototype && prototype !== Object.prototype && prototype !== missProxy;
  ) {
    const owner = prototype.constructor?.name || name;
    instrumentPrototype(owner, prototype);
    const parent = Object.getPrototypeOf(prototype);
    if (parent === Object.prototype && !hostPrototypes.has(prototype)) probeRoot(prototype);
    prototype = parent;
  }
}

// Interfaces a window exposes that the runtime doesn't export, and the window's
// own methods (getComputedStyle, matchMedia, ...), named "window.<member>".
function instrumentWindow(window) {
  for (const name of Object.getOwnPropertyNames(window)) {
    if (!/^[A-Z]/.test(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && "value" in descriptor && isInterface(descriptor.value)) {
      instrumentClass(name, descriptor.value);
    }
  }
}

function snapshot() {
  const members = {};
  for (let id = 0; id < keys.length; id++) {
    if (calls[id] > 0) {
      members[keys[id]] = [calls[id], top[id], windows[id]];
    }
  }
  const thrown = {};
  for (const [key, entry] of errors) {
    thrown[key] = { count: entry.count, messages: Object.fromEntries(entry.messages) };
  }
  const args = {};
  for (const [key, byLabel] of argCounts) {
    args[key] = Object.fromEntries([...byLabel].sort((a, b) => b[1] - a[1]));
  }
  return {
    pid: process.pid,
    cwd: process.cwd(),
    argv: process.argv.slice(1, 3),
    windows: windowEpoch,
    members,
    errors: thrown,
    misses: Object.fromEntries(misses),
    args
  };
}

function flush() {
  if (!dirty || !directory) return;
  dirty = false;
  try {
    mkdirSync(directory, { recursive: true });
    const file = join(directory, `usage-${process.pid}-${threadId}.json`);
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify(snapshot()));
    renameSync(temporary, file);
  } catch {
    // Research output only; a failed write leaves the last one.
  }
}

export function instrumentRuntime(namespace) {
  windowConstructor ??= namespace.Window;
  for (const name of Object.keys(namespace)) {
    const value = namespace[name];
    if (/^[A-Z]/.test(name) && isInterface(value)) {
      instrumentClass(name, value);
    }
  }
  if (!started) {
    started = true;
    setInterval(flush, 500).unref();
    process.on("exit", flush);
    // Vitest's forks pool stops workers with SIGTERM: write, then die of it.
    process.once("SIGTERM", () => {
      dirty = true;
      flush();
      process.kill(process.pid, "SIGTERM");
    });
    // Environment teardown closes the window; write each file's counts then.
    const close = namespace.Window?.prototype?._closeBeforeExit;
    if (typeof close === "function") {
      namespace.Window.prototype._closeBeforeExit = function (...args) {
        try {
          return Reflect.apply(close, this, args);
        } finally {
          dirty = true;
          flush();
        }
      };
    }
  }
}
