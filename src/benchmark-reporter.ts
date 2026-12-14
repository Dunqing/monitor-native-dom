import { createHash } from "node:crypto";
import { relative } from "node:path";
import type { TestModule } from "vitest/node";

export default class BenchmarkReporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const tests: string[] = [];
    const pools = new Set<string>();
    const domPools = new Set<string>();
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
