// t146: base-ui-solid's renderOnServer browser command, registered in process for
// @native-dom/vitest/browser. It renders with the project's own SSR helper, as its jsdom mode does.
// That helper starts a Vite server, which calls setTimeout(...).unref(): it runs with Node's timers,
// not the window's (whose setTimeout returns integer ids, as in Chromium).
import * as nodeTimers from 'node:timers';
import { registerCommands } from '@native-dom/vitest/browser/commands';

const names = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const;

registerCommands({
  async renderOnServer(moduleId: string, exportName: string, props: unknown) {
    const saved = names.map((n) => (globalThis as any)[n]);
    names.forEach((n) => ((globalThis as any)[n] = (nodeTimers as any)[n]));
    try {
      const server = await import('./test/ssr/renderOnServer.mts');
      return await server.renderOnServer(moduleId, exportName, props);
    } finally {
      names.forEach((n, i) => ((globalThis as any)[n] = saved[i]));
    }
  },
});
