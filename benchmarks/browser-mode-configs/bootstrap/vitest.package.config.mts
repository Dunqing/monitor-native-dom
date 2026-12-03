// t146: Bootstrap's JavaScript unit specs (plain DOM, Jasmine API mapped onto Vitest) on
// native-dom through @native-dom/vitest/browser. Copy to the checkout's js/tests/.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_FS_CACHE         optional per-install fsModuleCachePath
import { mergeConfig } from 'vitest/config'
import base from './vitest.config.mts'

const { nativeDomBrowser } = await import(process.env.ND_BROWSER_PACKAGE!)

export default mergeConfig(base, {
  plugins: [nativeDomBrowser()],
  // The package is installed outside the checkout.
  server: { fs: { allow: ['/'] } },
  test: {
    ...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {})
  }
})
