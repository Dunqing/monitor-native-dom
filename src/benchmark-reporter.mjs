import { createHash } from "node:crypto";
import { relative } from "node:path";

// Vitest loads custom reporters through the project's Vite plugins. Keep this plain JS so
// projects such as Preact, whose Babel plugin parses external modules as JS, can load it.
export default class BenchmarkReporter {
  /** @param {readonly import("vitest/node").TestModule[]} modules */
  onTestRunEnd(modules) {
    const tests = [];
    const pools = new Set();
    const domPools = new Set();
    for (const module of modules) {
      const file = relative(process.cwd(), module.moduleId);
      const { pool, environment } = module.project.config;
      pools.add(pool);
      if (environment !== "node" || process.env.ND_BROWSER_PACKAGE) domPools.add(pool);
      for (const test of module.children.allTests()) {
        tests.push(JSON.stringify([file, test.fullName, test.result().state]));
      }
    }
    const digest = createHash("sha256").update(tests.sort().join("\n")).digest("hex");
    const workload = {
      digest,
      count: tests.length,
      pools: [...pools].sort(),
      domPools: [...domPools].sort()
    };
    process.stdout.write(`\n[native-dom:workload] ${JSON.stringify(workload)}\n`);
  }
}
