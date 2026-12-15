import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configFiles = ["vitest.config", "vite.config"].flatMap((name) =>
  ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `${name}.${ext}`)
);

export function realmArgs(cwd: string, args: string[], entry: string): string[] {
  const index = args.indexOf("--config");
  const file =
    index === -1 ? configFiles.find((name) => existsSync(join(cwd, name))) : args[index + 1];
  const wrapper = join(cwd, "vitest.native-dom-realm.config.mts");
  writeFileSync(
    wrapper,
    [
      file ? `import base from ${JSON.stringify(resolve(cwd, file))};` : "const base = {};",
      `import { withRealmPool } from ${JSON.stringify(fileURLToPath(import.meta.url))};`,
      `export default withRealmPool(base, ${JSON.stringify(entry)});`
    ].join("\n")
  );
  const result = [...args];
  if (index === -1) result.push("--config", wrapper);
  else result[index + 1] = wrapper;
  return result;
}

interface Config {
  plugins?: unknown[];
  test?: { projects?: Config[]; environment?: string; pool?: unknown };
}

export function withRealmPool(base: Config | ((env: unknown) => Promise<Config>), entry: string) {
  return async (env: unknown) => {
    const config = await (typeof base === "function" ? base(env) : base);
    const browser = process.env.ND_BROWSER_PACKAGE === entry;
    const { realmPool, nativeDom } = await import(
      browser ? entry : join(dirname(entry), "config.js")
    );
    let selected = 0;
    for (const project of config.test?.projects ?? [config]) {
      if (typeof project !== "object" || !project)
        throw new Error("Expected an inline Vitest project");
      const test = (project.test ??= {});
      if (!browser && !process.argv.includes("--environment") && test.environment !== entry)
        continue;
      const pool = realmPool();
      test.pool = pool;
      // Copy the list: projects spread from one base (element-web's unit and unit-node)
      // share its plugins array, and the check below must not reach unselected ones.
      const plugins = (project.plugins = [...(project.plugins ?? [])]);
      if (!browser) plugins.push(nativeDom());
      plugins.push({
        name: "benchmark-realm-pool",
        configureVitest({ project }: { project: { config: { pool: string } } }) {
          if (project.config.pool !== pool.name) {
            throw new Error(`Expected ${pool.name}, got ${project.config.pool}`);
          }
        }
      });
      selected++;
    }
    if (!selected) throw new Error("No native-dom project selected for realmPool()");
    return config;
  };
}
