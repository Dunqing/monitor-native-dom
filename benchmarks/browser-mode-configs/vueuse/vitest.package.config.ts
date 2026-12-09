// t146: VueUse's "browser" project (packages/**/*.browser.test.ts) on native-dom through
// @native-dom/vitest/browser. Copy to the checkout's root, next to vitest.config.ts.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_FS_CACHE         optional per-install fsModuleCachePath
import { mergeConfig } from 'vitest/config'
import base from './vitest.config.ts'

const { nativeDomBrowser } = await import(process.env.ND_BROWSER_PACKAGE!)

const project = (base as any).test.projects.find((p: any) => p.test?.name === 'browser')
const { browser, name: _name, ...browserTest } = project.test
const config: any = { ...(base as any), test: { ...(base as any).test } }
delete config.test.projects

export default mergeConfig(config, {
  plugins: [nativeDomBrowser()],
  // The browser project's own alias (Vue's runtime compiler build).
  resolve: project.resolve,
  // The package is installed outside the checkout.
  server: { fs: { allow: ['/'] } },
  test: {
    ...browserTest,
    browser: { viewport: browser.viewport, locators: browser.locators },
    ...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {}),
  },
})
