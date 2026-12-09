// t58: bits-ui's "browser" project on native-dom through @native-dom/vitest/browser (not the
// research shim). Copy to bits-ui/tests/.
//   ND_BROWSER_PACKAGE  path to an installed @native-dom/vitest/dist/browser/index.js
//   ND_INCLUDE          optional glob to replace the include list
import { mergeConfig } from "vitest/config";
import base from "./vite.config.ts";

const { nativeDomBrowser } = await import(process.env.ND_BROWSER_PACKAGE!);

const browserProject = (base as any).test.projects[0].test;
const { browser: _browser, name: _name, ...browserTest } = browserProject;
const config: any = { ...(base as any) };
config.test = { ...config.test };
delete config.test.projects;

export default mergeConfig(config, {
	plugins: [nativeDomBrowser()],
	// The package is installed outside the checkout.
	server: { fs: { allow: ["/"] } },
	test: {
		...browserTest,
		// bits-ui sets no viewport: Vitest's default, 414x896, which the provider applies.
		browser: { viewport: _browser.viewport },
		...(process.env.ND_INCLUDE ? { include: [process.env.ND_INCLUDE] } : {}),
		// One module cache per install: Vitest 5's shared default mixes install copies (t118).
		...(process.env.ND_FS_CACHE ? { fsModuleCachePath: process.env.ND_FS_CACHE } : {}),
		// The project retries 3x in Chromium; baselines use 0 in every environment.
		retry: 0,
	},
});
