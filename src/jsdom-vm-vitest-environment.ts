// Vitest's built-in jsdom environment for vm-pool runs, plus the Node globals the vm context
// lacks (vm-pool-globals.ts). The built-in environment comes from the suite's own Vitest, so
// it loads the suite's own jsdom as the plain "jsdom" environment does.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Environment } from "vitest/runtime";
import { copyNodeGlobals } from "./vm-pool-globals.js";

const suiteRequire = createRequire(join(process.cwd(), "package.json"));
const { builtinEnvironments } = (await import(
  /* @vite-ignore */ pathToFileURL(suiteRequire.resolve("vitest/runtime")).href
)) as typeof import("vitest/runtime");
const jsdom = builtinEnvironments.jsdom as Environment;

export const environment: Environment = {
  ...jsdom,
  async setupVM(options) {
    const vm = await jsdom.setupVM!(options);
    copyNodeGlobals(vm.getVmContext());
    return vm;
  }
};

export default environment;
