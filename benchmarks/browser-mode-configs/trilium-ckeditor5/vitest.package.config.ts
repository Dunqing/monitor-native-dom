// Trilium's packages/ckeditor5 browser tests on native-dom through @native-dom/vitest/browser.
// Copy to packages/ckeditor5, next to vitest.config.ts.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_FS_CACHE         optional per-install fsModuleCachePath
import { mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";

const { nativeDomBrowser } = await import(process.env.ND_BROWSER_PACKAGE!);

const config: any = { ...(base as any), test: { ...(base as any).test } };
// The project's browser block (Playwright's Chromium) goes to the plugin, which turns it off.
config.test.browser = { ...config.test.browser, instances: [{ browser: "chromium" }] };

export default mergeConfig(config, {
  plugins: [nativeDomBrowser()],
  // The package is installed outside the checkout.
  server: { fs: { allow: ["/"] } },
  test: {
    ...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {})
  }
});
