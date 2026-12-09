// t155: t146's config, with the renderOnServer command left to the project's own
// test.browser.commands, which @native-dom/vitest/browser runs in Vitest's main process from t155 on.
// ND_INPROCESS_COMMANDS=1 registers it in each worker instead, as t146 did (for builds before t155).
// t146: base-ui-solid's Chromium unit projects (base-ui-solid and @base-ui-solid/utils, as
// `pnpm test:chromium` runs them) on native-dom through @native-dom/vitest/browser. Copy to the
// checkout's root with base-ui-solid-commands.ts; run with VITEST_ENV=chromium TZ=UTC.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_FS_CACHE         optional per-install fsModuleCachePath
import { resolve } from 'node:path';
import { defineConfig, mergeConfig } from 'vitest/config';
import shared from './vitest.shared.mts';

const pkg = process.env.ND_BROWSER_PACKAGE!;
const { nativeDomBrowser } = await import(pkg);
// v22: ND_REUSE=1 (the base-ui-solid-reuse project) adds nativeDom({ reuseWorkers: true }) from the
// same install. youngGeneration: false is the default since t542; it stays explicit so an
// older install on the other side of an A/B runs the same config.
const reuse = process.env.ND_REUSE
  ? [
      (await import(pkg.replace(/browser\/index\.js$/, 'config.js'))).nativeDom({
        reuseWorkers: true,
        youngGeneration: false,
      }),
    ]
  : [];

const project = (dir: string, name: string) => {
  // The shared config sets environment: 'jsdom' for its jsdom mode, and nativeDomBrowser() keeps a
  // project's own environment: drop it, or the run is jsdom (t146's first run was). The browser
  // block stays (the plugin turns it off): without browser.enabled, Solid's plugin defaults the
  // environment to jsdom again.
  const { environment: _env, environmentOptions: _envOptions, ...test } = (shared as any).test;
  return mergeConfig({ ...(shared as any), test }, {
    root: resolve(import.meta.dirname, dir),
    plugins: [nativeDomBrowser(), ...reuse],
    resolve: {
      alias: [
        {
          find: /^@native-dom\/vitest\/browser\/commands$/,
          replacement: pkg.replace(/index\.js$/, 'commands-public.js'),
        },
      ],
    },
    test: {
      name,
      // The renderOnServer command: in the main process (the project's browser.commands), or with
      // ND_INPROCESS_COMMANDS=1 in each worker (as t146 did).
      setupFiles: process.env.ND_INPROCESS_COMMANDS
        ? [resolve(import.meta.dirname, 'base-ui-solid-commands.ts')]
        : [],
      // Solid is one copy: externalized, @solidjs/testing-library (CJS) requires its own
      // @solidjs/web through Node, and components it renders lose Solid's delegated events.
      server: { deps: { inline: [/@solidjs\/testing-library/] } },
      ...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {}),
    },
  });
};

export default defineConfig({
  // The package is installed outside the checkout.
  server: { fs: { allow: ['/'] } },
  test: { projects: [project('packages/solid', 'base-ui-solid'), project('packages/utils', '@base-ui-solid/utils')] },
});
