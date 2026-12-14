// Node globals that Vitest's vm pools leave out of the DOM's vm context, and which libraries
// such as msw read when they load (BroadcastChannel under happy-dom, WritableStream under
// jsdom). Copied from the main realm into every side's context, so all sides run the same setup.
import * as workerThreads from "node:worker_threads";
import * as streamWeb from "node:stream/web";

export function copyNodeGlobals(context: Record<string, unknown>): void {
  context.BroadcastChannel ??= workerThreads.BroadcastChannel;
  for (const [name, value] of Object.entries(streamWeb)) {
    context[name] ??= value;
  }
}
