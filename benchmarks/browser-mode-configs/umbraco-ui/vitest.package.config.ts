// t146: Umbraco.UI's browser tests (Lit web components) on native-dom through
// @native-dom/vitest/browser. Copy to the checkout's root, next to vite.config.ts.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_FS_CACHE         optional per-install fsModuleCachePath
import { mergeConfig } from 'vitest/config';
import base from './vite.config.ts';

const { nativeDomBrowser } = await import(process.env.ND_BROWSER_PACKAGE!);

const config: any = { ...(base as any), test: { ...(base as any).test } };
// The project's browser block (Chromium only outside CI) goes to the plugin, which turns it off.
config.test.browser = { ...config.test.browser, instances: [{ browser: 'chromium' }] };

export default mergeConfig(config, {
  plugins: [nativeDomBrowser()],
  // The package is installed outside the checkout.
  server: { fs: { allow: ['/'] } },
  test: {
    ...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {}),
  },
});
