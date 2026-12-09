// Runs projects' own Vitest browser-mode tests on native-dom, through
// @native-dom/vitest/browser installed by bench:real:install, or on Chromium
// through the project's own browser project, and reports pass counts and wall
// times. It is a correctness harness: it times single runs only for reference.
// The rotating timing scripts (Chromium, native-dom and an A/A copy) are on
// the research branch.
//
//   bench:browser -- [--project=vuetify,preact] [--mode=native-dom,chromium]
//                    [--runs=N] [--json[=<path>]] [--shard=i/n] [--allow-debug-binding]
//                    [--playwright-browsers=/opt/pw-browsers]
//
// Set the checkouts up with bench:real:setup (their dirs are the project names,
// and vueuse-browser for VueUse) and install native-dom with a binding built
// with --features layout. The configs in benchmarks/browser-mode-configs are
// copied into each checkout before its runs.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  findPackage,
  inspectInstalledBinding,
  isDebugBinding,
  linkNativeDomForSuite,
  nativeDomInstallRoot,
  projectRoot,
  readInstallSource,
  realworldRoot,
  staleInstalledFiles
} from "./realworld-native-dom.js";
import { parseTestCounts, type TestCounts } from "./realworld-output.js";
import { type Shard, parseShard, shardArgument } from "./realworld-shard.js";
import { readRealworldRepos, suiteCheckout } from "./realworld-repos.js";

type Mode = "native-dom" | "chromium";

interface BrowserProject {
  name: string;
  /** The checkout under the real-world root (see realworld-repos.json). */
  checkout: string;
  /** The directory under benchmarks/browser-mode-configs, when it isn't the name. */
  configs?: string;
  /** Where Vitest runs, relative to the checkout. */
  cwd: string;
  /** Where the files of benchmarks/browser-mode-configs/<name> go, relative to cwd. */
  configDir: string;
  /** The native-dom config, relative to cwd. */
  config: string;
  /** Arguments that select the project's own Chromium browser project. */
  chromiumArgs: string[];
  env?: Record<string, string>;
  /** Files left out in every mode, with why. */
  excludedFiles?: { glob: string; reason: string }[];
}

const projects: BrowserProject[] = [
  {
    // Vitest 4.1 moved to 5.1.2 by its setup script. Its custom commands use
    // Playwright, so vuetify-commands.ts registers in-process versions; without
    // them every test is skipped.
    name: "vuetify",
    checkout: "vuetify",
    cwd: "packages/vuetify",
    configDir: ".",
    config: "vitest.package.config.ts",
    chromiumArgs: ["--project", "browser"]
  },
  {
    name: "bits-ui",
    checkout: "bits-ui",
    cwd: "tests",
    configDir: ".",
    config: "vitest.package.config.ts",
    // The project retries 3 times in Chromium; every mode runs with none.
    chromiumArgs: ["--project", "browser", "--browser", "chromium", "--retry=0"]
  },
  {
    name: "umbraco-ui",
    checkout: "umbraco-ui",
    cwd: ".",
    configDir: ".",
    config: "vitest.package.config.ts",
    chromiumArgs: []
  },
  {
    name: "bootstrap",
    checkout: "bootstrap",
    cwd: ".",
    configDir: "js/tests",
    config: "js/tests/vitest.package.config.mts",
    chromiumArgs: ["--config", "js/tests/vitest.config.mts"],
    excludedFiles: [
      {
        glob: "js/tests/unit/collapse.spec.js",
        reason: "recurses until the stack overflows on native-dom, and the run never ends"
      }
    ]
  },
  {
    name: "preact",
    checkout: "preact",
    cwd: ".",
    configDir: ".",
    config: "vitest.package.config.mjs",
    chromiumArgs: ["--project", "1 (chromium)"]
  },
  {
    name: "vueuse",
    checkout: "vueuse-browser",
    cwd: ".",
    configDir: ".",
    config: "vitest.package.config.ts",
    chromiumArgs: ["--project", "browser (chromium)"]
  },
  {
    name: "base-ui-solid",
    checkout: "base-ui-solid",
    cwd: ".",
    configDir: ".",
    config: "vitest.package.config.mts",
    chromiumArgs: [
      "--project",
      "base-ui-solid (chromium)",
      "--project",
      "@base-ui-solid/utils (chromium)"
    ],
    env: { VITEST_ENV: "chromium", TZ: "UTC" }
  },
  {
    // base-ui-solid with nativeDom({ reuseWorkers: true }) (ND_REUSE in its
    // config), the browser-mode setting packages/vitest/README.md recommends.
    // Its Chromium mode is base-ui-solid's.
    name: "base-ui-solid-reuse",
    checkout: "base-ui-solid",
    configs: "base-ui-solid",
    cwd: ".",
    configDir: ".",
    config: "vitest.package.config.mts",
    chromiumArgs: [
      "--project",
      "base-ui-solid (chromium)",
      "--project",
      "@base-ui-solid/utils (chromium)"
    ],
    env: { VITEST_ENV: "chromium", TZ: "UTC", ND_REUSE: "1" }
  }
];

interface BrowserRun {
  project: string;
  mode: Mode;
  index: number;
  exitCode: number | null;
  wallMs: number;
  /** --shard's "i/n": the run covers only that part of the project's files. */
  shard?: string;
  tests?: TestCounts;
  outputFile?: string;
}

const options = parseArguments(process.argv.slice(2));
const repos = readRealworldRepos();
const binding = options.modes.includes("native-dom") ? checkBinding() : undefined;
const runs: BrowserRun[] = [];
const checkouts: Record<string, ReturnType<typeof suiteCheckout>> = {};

for (const project of options.projects) {
  const cwd = join(realworldRoot, project.checkout, project.cwd);
  if (!existsSync(cwd)) {
    console.warn(
      `skip ${project.name}: missing ${cwd}; set it up with \`pnpm bench:real:setup ${project.checkout}\``
    );
    continue;
  }
  const checkout = suiteCheckout(cwd, repos);
  checkouts[project.name] = checkout;
  if (checkout && !checkout.pinned) {
    console.warn(
      `${project.name}: ${checkout.dir} is at ${checkout.commit ?? "an unknown commit"}, not its pin`
    );
  }
  console.log(`\n${project.name} [${options.modes.join(", ")}]`);
  const configs = join(
    projectRoot,
    "benchmarks",
    "browser-mode-configs",
    project.configs ?? project.name
  );
  for (const file of readdirSync(configs)) {
    copyFileSync(join(configs, file), join(cwd, project.configDir, file));
  }
  for (const file of project.excludedFiles ?? []) {
    console.log(`  excluded in every mode: ${file.glob} (${file.reason})`);
  }
  const browserPackage = options.modes.includes("native-dom")
    ? join(
        linkNativeDomForSuite(`browser-${project.name}`, cwd, [
          "vitest",
          "@vitest/browser-playwright",
          "@vitest/browser"
        ]),
        "@native-dom",
        "vitest",
        "dist",
        "browser",
        "index.js"
      )
    : undefined;
  for (let index = 1; index <= options.runs; index++) {
    for (const mode of options.modes) {
      const run = runProject(project, cwd, mode, index, browserPackage);
      runs.push(run);
      const counts = run.tests
        ? `${run.tests.passed}/${run.tests.total} passed, ${run.tests.failed} failed, ${run.tests.skipped} skipped`
        : "no test summary";
      console.log(
        `  [${mode}] run ${index}: exit=${run.exitCode ?? "signal"} ${counts} wall=${(run.wallMs / 1000).toFixed(1)}s${run.outputFile ? ` log=${run.outputFile}` : ""}`
      );
    }
  }
}

if (options.json) {
  const report = JSON.stringify(
    { nativeBinding: binding, checkouts, ...(options.shard ? { shard: options.shard } : {}), runs },
    null,
    2
  );
  if (options.jsonFile) {
    writeFileSync(options.jsonFile, `${report}\n`);
    console.log(`JSON report written to ${options.jsonFile}`);
  } else {
    console.log(report);
  }
}
if (runs.some((run) => !run.tests)) {
  console.error("Some runs printed no test summary; see their logs.");
  process.exitCode = 1;
}

function runProject(
  project: BrowserProject,
  cwd: string,
  mode: Mode,
  index: number,
  browserPackage: string | undefined
): BrowserRun {
  const vitest = findPackage(cwd, "vitest");
  if (!vitest) {
    throw new Error(`Could not find vitest from ${cwd}`);
  }
  const args = [
    join(vitest, "vitest.mjs"),
    "run",
    ...(mode === "chromium" ? project.chromiumArgs : ["--config", project.config]),
    ...(project.excludedFiles ?? []).flatMap((file) => ["--exclude", file.glob]),
    ...[shardArgument(options.shard)].filter((arg) => arg !== undefined)
  ];
  const env: Record<string, string | undefined> = { ...process.env, ...project.env };
  if (mode === "native-dom") {
    env.ND_BROWSER_PACKAGE = browserPackage;
    // One module cache per install: Vitest 5's shared default mixes install copies.
    env.ND_FS_CACHE = join(nativeDomInstallRoot, "fs-cache", project.name);
  } else if (options.playwrightBrowsers) {
    env.PLAYWRIGHT_BROWSERS_PATH = linkPlaywrightBrowsers(cwd, options.playwrightBrowsers);
  }
  const start = performance.now();
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: options.timeoutMinutes * 60_000,
    maxBuffer: 256 * 1024 * 1024
  });
  const wallMs = performance.now() - start;
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const directory = join(projectRoot, "tmp", "browser-mode");
  mkdirSync(directory, { recursive: true });
  const outputFile = join(directory, `${project.name}-${mode}-${index}.log`);
  writeFileSync(outputFile, output);
  return {
    project: project.name,
    mode,
    index,
    exitCode: result.status,
    wallMs,
    ...(options.shard ? { shard: `${options.shard.index}/${options.shard.count}` } : {}),
    tests: parseTestCounts(output),
    outputFile
  };
}

// Each project's Playwright expects its own chromium-headless-shell revision.
// Links every revision the projects expect to the newest headless shell in
// the given directory, such as a container's preinstalled /opt/pw-browsers.
function linkPlaywrightBrowsers(cwd: string, source: string): string {
  const shells = readdirSync(source)
    .filter((name) => name.startsWith("chromium_headless_shell-"))
    .sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]));
  const shell = shells.at(-1);
  if (!shell) {
    throw new Error(`No chromium_headless_shell-* in ${source}`);
  }
  const playwrightCore =
    findPackage(cwd, "playwright-core") ??
    [findPackage(cwd, "playwright"), findPackage(cwd, "@vitest/browser-playwright")]
      .filter((directory): directory is string => directory !== undefined)
      .map((directory) => findPackage(directory, "playwright-core"))
      .find(Boolean);
  if (!playwrightCore) {
    throw new Error(`Could not find playwright-core from ${cwd}`);
  }
  const { browsers } = JSON.parse(readFileSync(join(playwrightCore, "browsers.json"), "utf8")) as {
    browsers: { name: string; revision: string }[];
  };
  const target = join(realworldRoot, ".playwright-browsers");
  mkdirSync(target, { recursive: true });
  for (const browser of browsers.filter((entry) => entry.name === "chromium-headless-shell")) {
    const link = join(target, `chromium_headless_shell-${browser.revision}`);
    rmSync(link, { force: true });
    symlinkSync(join(source, shell), link);
  }
  return target;
}

function checkBinding() {
  const stale = staleInstalledFiles();
  if (stale.length > 0) {
    console.error(`The native-dom install in ${nativeDomInstallRoot} is stale:`);
    for (const problem of stale.slice(0, 5)) {
      console.error(`- ${problem}`);
    }
    console.error("Reinstall it with `pnpm bench:real:install`.");
    process.exit(1);
  }
  const installed = inspectInstalledBinding();
  if (!installed) {
    throw new Error("Could not locate the native-dom binding loaded by @native-dom/runtime");
  }
  if (!installed.features.includes("layout")) {
    console.error(
      `${installed.path} has no layout feature; browser mode needs one: in the native-dom checkout, (cd packages/native-core && pnpm exec napi build --platform --release --features layout), then reinstall`
    );
    process.exit(1);
  }
  const debug = isDebugBinding(installed.path);
  if (debug && !options.allowDebugBinding) {
    console.error(`${installed.path} is a debug build; pass --allow-debug-binding to run anyway`);
    process.exit(1);
  }
  const source = readInstallSource();
  console.log(
    `native-dom binding: ${installed.path} (${debug ? "debug" : "release"}, ${installed.features.join("+")}${source?.commit ? `, ${source.commit.slice(0, 10)}${source.dirty ? " dirty" : ""}` : ""})`
  );
  return {
    path: installed.path,
    profile: debug ? "debug" : "release",
    features: installed.features,
    commit: source?.commit,
    dirty: source?.dirty
  };
}

function parseArguments(args: string[]) {
  let selected = projects;
  let modes: Mode[] = ["native-dom"];
  let runs = 1;
  let json = false;
  let jsonFile: string | undefined;
  let shard: Shard | undefined;
  let allowDebugBinding = false;
  let playwrightBrowsers: string | undefined;
  let timeoutMinutes = 40;
  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    const [name, value = ""] = arg.split(/=(.*)/s, 2);
    if (name === "--project") {
      const names = value.split(",");
      const unknown = names.filter((entry) => !projects.some((project) => project.name === entry));
      if (unknown.length > 0) {
        throw new Error(
          `Unknown project(s) ${unknown.join(", ")}; known: ${projects.map((project) => project.name).join(", ")}`
        );
      }
      selected = projects.filter((project) => names.includes(project.name));
    } else if (name === "--mode") {
      modes = value.split(",") as Mode[];
      if (modes.some((mode) => mode !== "native-dom" && mode !== "chromium")) {
        throw new Error(`--mode takes native-dom and chromium, not ${value}`);
      }
    } else if (name === "--runs") {
      runs = Number(value);
    } else if (name === "--timeout-minutes") {
      timeoutMinutes = Number(value);
    } else if (name === "--json") {
      json = true;
      // pnpm runs the script in packages/bench; resolve against the caller's directory.
      jsonFile = value ? resolve(process.env.INIT_CWD ?? process.cwd(), value) : undefined;
    } else if (name === "--shard") {
      shard = parseShard(value);
    } else if (name === "--allow-debug-binding") {
      allowDebugBinding = true;
    } else if (name === "--playwright-browsers") {
      playwrightBrowsers = value;
    } else {
      throw new Error(`Unknown option ${arg}`);
    }
  }
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error("--runs takes a positive integer");
  }
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
    throw new Error("--timeout-minutes takes a positive number");
  }
  return {
    projects: selected,
    modes,
    runs,
    json,
    jsonFile,
    shard,
    allowDebugBinding,
    playwrightBrowsers,
    timeoutMinutes
  };
}
