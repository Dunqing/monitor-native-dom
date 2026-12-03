// t146: Preact's browser project (core, hooks, compat, debug, ...) on native-dom through
// @native-dom/vitest/browser. Copy to the checkout's root, next to vitest.config.mjs.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_FS_CACHE         optional per-install fsModuleCachePath
import { mergeConfig } from 'vitest/config';
import base from './vitest.config.mjs';

const { nativeDomBrowser } = await import(process.env.ND_BROWSER_PACKAGE);

// projects[1] is the browser project; it extends the root config.
const { browser, ...browserTest } = base.test.projects[1].test;
const config = { ...base, test: { ...base.test } };
delete config.test.projects;

export default mergeConfig(config, {
	plugins: [nativeDomBrowser()],
	// The package is installed outside the checkout.
	server: { fs: { allow: ['/'] } },
	test: {
		...browserTest,
		browser: { viewport: browser.viewport },
		...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {})
	}
});
