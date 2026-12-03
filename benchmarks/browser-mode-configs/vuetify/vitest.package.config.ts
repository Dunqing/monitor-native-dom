// t58: Vuetify's "browser" project on native-dom through @native-dom/vitest/browser (not the
// research shim). Copy to vuetify/packages/vuetify/ with vuetify-commands.ts next to it.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
import { defineConfig } from 'vitest/config'
import baseConfig from './vitest.config'

const pkg = process.env.ND_BROWSER_PACKAGE!
const { nativeDomBrowser } = await import(pkg)

export default defineConfig(async env => {
  const config: any = await (baseConfig as any)(env)
  const browserProject = config.test.projects.find((p: any) => p.test.name === 'browser')
  delete config.test.projects
  // The package is installed outside the checkout.
  config.server = { ...config.server, fs: { allow: ['/'] } }
  config.resolve.alias = [
    { find: /^@native-dom\/vitest\/browser\/commands$/, replacement: pkg.replace(/index\.js$/, 'commands-public.js') },
    ...(Array.isArray(config.resolve.alias)
      ? config.resolve.alias
      : Object.entries(config.resolve.alias ?? {}).map(([find, replacement]) => ({ find, replacement }))),
  ]
  config.plugins = [nativeDomBrowser(), ...(config.plugins ?? [])]
  const { browser, ...browserTest } = browserProject.test
  config.test = {
    ...config.test,
    ...browserTest,
    // The size Vitest gives the tester iframe (1280x800 here); the provider starts each file at it.
    browser: { viewport: browser.viewport },
    name: undefined,
    setupFiles: [
      new URL('./vuetify-commands.ts', import.meta.url).pathname,
      ...config.test.setupFiles,
      ...browserTest.setupFiles,
    ],
    // One module cache per install: Vitest 5's shared default mixes install copies (t118).
    ...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {}),
    // Vue is one copy: @vue/test-utils and @testing-library/vue import it.
    server: { deps: { inline: [/@vue\/test-utils/] } },
  }
  return config
})
