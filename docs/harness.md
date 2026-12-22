# Real-world harness

How the harness runs real-world suites and browser-mode projects on native-dom, and compares it with happy-dom and jsdom. The [README](../README.md) covers getting started and CI. To check a native-dom branch before pushing it, run the workflows in Actions instead ([Checking a native-dom change](../README.md#checking-a-native-dom-change)); run locally to iterate on one suite, debug or profile, or change the harness.

## Root

`src/realworld.ts` (suite catalog in `src/realworld-suites.ts`) expects external repositories under:

```sh
/tmp/native-dom-realworld
```

Override that root with:

```sh
NATIVE_DOM_REALWORLD_ROOT=/path/to/repos pnpm bench:real
```

## Setting up the suites

The suites run in checkouts pinned by full commit in [`benchmarks/realworld-repos.json`](../benchmarks/realworld-repos.json). `bench:real:setup` clones each under the root and runs its setup script, `benchmarks/realworld-setup/<dir>.sh`, in it with `bash -euo pipefail` and `ROOT` and `DEPS` set. Git-hosted dependencies listed as a checkout's `deps` are cloned under `$NATIVE_DOM_REALWORLD_ROOT/deps` first. A checkout whose pin and script are unchanged since its last successful setup is skipped; `--force` sets it up again, and `--list` lists the checkouts.

```sh
pnpm bench:real:setup                     # every checkout
pnpm bench:real:setup tanstack-query antd  # some
```

A run warns when a suite's checkout is not at its pin, and the JSON report records each suite's checkout and commit under `checkouts`. To bump a pin, change the commit in `realworld-repos.json`, run `bench:real:setup` for it, and update the suite's known failures.

List tracked suites:

```sh
pnpm bench:real:list
```

## DOM environments

`--dom` takes a comma-separated list of `native-dom`, `happy-dom`, and `jsdom`; `--compare` runs all three. A suite runs only the environments it defines commands for. The jsdom runs use Vitest's built-in `jsdom` environment with the suite's own jsdom. The happy-dom runs use the harness's environment (`src/happy-dom-vitest-environment.ts`) with the harness's happy-dom, except in suites marked `ownHappyDom`, which use Vitest's built-in `happy-dom` environment with the suite's own happy-dom, the version their reports name; the harness's environment refuses to load in those runs. The comparison table shows each environment's median wall time with its min-max spread, and the happy/native and jsdom/native ratios.

`--dom` also takes `turbo-dom`, a third-party DOM ([@miaskiewicz/turbo-dom](https://www.npmjs.com/package/@miaskiewicz/turbo-dom)), which `--compare` leaves out. The harness does not install it. Install it in a separate directory with `npm install --ignore-scripts`, and set `NATIVE_DOM_REALWORLD_TURBO_DOM` to its package directory. Suites run through a config in `benchmarks/realworld-configs` take it there as a path, since Vitest 5 ignores the environment object its README shows. Its own cost counts the frames of that package. turbo-dom fails tests the suites' known failures don't list. `--skip-tests=<file>` reads a JSON object of suite name to full test names and skips them in every environment for that run, so all environments still run the same tests. `--known-failures-for=<doms>` applies the known failures and excluded files scoped to those environments instead of the run's own, so an A/A run of native-dom alone (`--dom=native-dom --known-failures-for=native-dom,happy-dom,jsdom`) runs the same tests as the `--compare` run it controls.

Warmup runs come first, then the measured runs alternate between environments, rotating the order each round, so changes in machine load spread across all of them.

A run of one environment checks correctness: it stops at the first failing run, and so at the first failing suite. A run of several environments, such as `--compare`, compares them and keeps going: an environment whose run fails drops out of the rest of that suite's timed runs, while the other environments and the later suites still run. With `--own-cost` it still gets its profiled runs when it failed only on tests (see [Own cost](#own-cost)). The run still exits non-zero, and the JSON report marks the failing environment's summaries, under `summaries` and `ownCost.suites`, with `"failing": true`. Its numbers are printed with "failing" and count toward no ratio, and `bench:real:guard` uses them for no budget or ratio.

### Installed native-dom

The harness times native-dom installed from packed packages, as users get it. `bench:real:install` packs `@native-dom/native-core`, `@native-dom/runtime`, `@native-dom/vitest` and `@native-dom/jest-environment`, installs them with npm into `$NATIVE_DOM_REALWORLD_ROOT/.native-dom-install`, and copies in the binding. Vitest imports an environment through its module runner, which leaves only modules under `node_modules` to Node. Loaded from a native-dom workspace, the runtime resolves to `packages/runtime/dist`, so Vite transforms and evaluates all of it in every worker: on `tldraw-editor` that added about 3.5 s of summed environment time and 7% wall time. Each suite then gets its own copy under `.native-dom-install/suites/<suite>/node_modules`, made of hard links to the install plus a link to the suite's own `vitest`, so the environment's `vitest/...` imports resolve to the suite's Vitest as they would in a project. Vitest imports an environment under `node_modules` through Node, so without that link forked workers fail to load it.

The packages come from a built native-dom checkout or from tarballs packed from one; there is no default:

```sh
pnpm bench:real:install --native-dom=/path/to/native-dom                       # a built checkout
pnpm bench:real:install --native-dom=/path/to/native-dom --pack=/tmp/nd-packed # pack it, don't install
pnpm bench:real:install --tarballs=/tmp/nd-packed                              # install what --pack wrote
```

Build the checkout first, in native-dom: `(cd packages/native-core && pnpm exec napi build --platform --release)`, then `pnpm -w build` without native-core (`pnpm exec vp run --filter './packages/*' --filter '!@native-dom/native-core' build`), which would otherwise replace the release binding with a debug one. [`scripts/build-native-dom.sh`](../scripts/build-native-dom.sh) does both and packs the result, as the workflows do.

A packed directory holds the four tarballs, the binding and `native-dom-source.json` with the commit. The install records its source, the commit and whether the checkout's tracked files were dirty, and the hashes of the files it installed in `.native-dom-install/native-dom-source.json`. Before running, the harness refuses a stale install: files changed since the install, or, for an install from a checkout, JavaScript or a release binding in that checkout that differs from the installed copy. JSON reports record the commit under `nativeBinding.commit`.

## Release binding check

Before timing native-dom, the harness loads `@native-dom/native-core` the way the installed `@native-dom/runtime` does and checks the `.node` file it picked for Cargo's debug profile: debug builds enable overflow checks, so their panic messages ("attempt to add with overflow") are in the binary, and release builds leave them out. Size is no guide: a release build is about 15 MB and a debug one about 25 MB. Debug timings can be 30% slower on real suites and reverse a comparison, so the harness refuses to run with a debug binding. `--allow-debug-binding` runs anyway, with a loud warning. JSON reports record the binding under `nativeBinding`, and `bench:real:guard` fails reports that timed a debug build.

## Known failures

A suite can list `knownFailures` by full test name with a reason. The harness skips them with `--testNamePattern` in every environment, so all environments run the same tests, and any other failure still fails the run (see [DOM environments](#dom-environments) for what a comparison does then). Remove an entry once the test passes in every environment. Names join describe blocks and the test title with `" > "`, as Vitest 5 matches them. `excludedFiles` leaves whole test files out of every environment, for files that pin their own environment in a docblock. The harness passes them to Vitest as `--exclude`, which Vitest applies from the project's `dir` and drops for a project in `test.projects` that sets its own `exclude`, so it also passes their globs in `NATIVE_DOM_REALWORLD_EXCLUDE`, a JSON array, and the harness's project-based configs add them to their projects' `exclude` (nuxt-ui's rebased on its `./test` dir). A run whose workload names an excluded file fails with an environment error, so an exclusion that doesn't take can't quietly change what a comparison runs. An entry or group with `"doms": ["happy-dom"]` is a failure of those environments only: it applies only to runs that include one of them, and then in every environment of the run, so a comparison still runs the same tests everywhere while the default native-dom-only run, which checks correctness, runs the tests only happy-dom fails. Suites with many known failures keep them in `benchmarks/realworld-known-failures/<suite>.json`, grouped by reason, and the harness adds them to the suite's list. A group with `"runInPlace": true` runs its tests instead of skipping them and accepts their failures, for tests whose failure depends on what ran before them in the file, where skipping one moves the failure to the next. A run's `failedTests` names only the unexpected failures, which fail it; the in-place failures that failed as expected are listed in `acceptedFailures` and counted separately in the printed output (`failed=` and `accepted=`). The runner's own `tests.failed` count includes both. A group can list `patterns` instead of `tests`: regular expressions that must match a whole name, for shared tests that fail under every component of a suite, where listing each name would pass the command-line length limit.

An entry can name `bindingFeatures`, such as `["layout"]` or `["stylo"]`, for tests that fail only with that feature: it then applies only when the run uses a binding with all of them. The harness reads the features from the NativeDocument methods those builds add, and prints them on the binding line. Layout counts only when the run lays windows out: the environments keep layout off by default, even on a layout binding, and `--layout` turns it on by passing `NATIVE_DOM_LAYOUT=1` to native-dom runs. `--layout` is refused on a binding without the feature, and the binding line reads "layout on" or "layout off". An entry with `withoutBindingFeatures`, such as `["layout"]`, is a failure of runs without those features: it applies only when the run lacks at least one of them, so tests that fail only with layout off run when layout is on. A failing run prints every failing test and writes its whole output to `tmp/realworld/<suite>-<dom>-<run>.log`.

## Phase timings

The harness records Vitest duration fields and `NATIVE_DOM_VITEST_PROFILE` setup timings when the environment emits them. Each Vitest command also gets `src/realworld-phase-reporter.ts`, which prints the absolute per-phase times; Vitest 5 shows them only as percentages in its Duration line.

Each run sets `NATIVE_DOM_REALWORLD_DOM` (`native-dom`, `happy-dom`, or `jsdom`) and `NATIVE_DOM_REALWORLD_ENVIRONMENT` (the environment module path, which for native-dom is the installed copy, or `jsdom` for Vitest's built-in environment). Where a suite's config sets an environment that `--environment` does not override, such as per-project environments, the suite runs a `vitest.native-dom.config.ts` that reads the latter; a few suites use one for other changes, such as element-web's below. Those configs live in `benchmarks/realworld-configs/<suite>/`, and the harness copies them into the suite's directory before each suite. A happy-dom or jsdom run that still sets up native-dom, or a passing native-dom run that sets it up in no test file, fails with an error instead of being reported under the wrong environment.

## API usage

`src/realworld-usage-hook.mjs` counts the DOM, CSSOM and HTML members a suite calls on native-dom, for research into which gaps the suites depend on. It is off unless preloaded:

```sh
pnpm bench:real:raw -- --suite=lexical --dom=native-dom --runs=1 --warmup=0 \
  --env=NODE_OPTIONS=--import=$PWD/src/realworld-usage-hook.mjs \
  --env=NATIVE_DOM_USAGE_DIR=/tmp/usage/lexical
```

When a process loads `@native-dom/runtime`, a module load hook hands the runtime's exports to `src/realworld-usage-shim.mjs`, which wraps every method and accessor on their prototypes (and on the interfaces a window exposes) with a counter. Each worker writes `usage-<pid>-<thread>.json` to `NATIVE_DOM_USAGE_DIR` as it goes and when its window closes: calls per member, the number of windows (about one per test file) that used it, the exceptions each member threw, and the arguments of a few members (selectors, event types, tag names, style properties, `getComputedStyle` pseudo-elements, `focus` and `scrollIntoView` options). With `NATIVE_DOM_USAGE_CHROMIUM` naming a JSON list of Chromium's interfaces and members, a Proxy at the top of each runtime prototype chain also counts lookups and `in` checks of members Chromium has and native-dom lacks; it returns what `Object.prototype` would, so feature detection behaves as before. Underscored internals are left alone, and runtime code that calls public members counts too. The wrappers slow the suite down, so don't time a usage run. native-dom's research branch has the aggregation scripts and the Chromium list (`research/browser-mode/data/2026-11-30-usage-gaps/`).

## Browser-mode suites

`bench:browser` runs projects' own Vitest browser-mode tests on native-dom, through `@native-dom/vitest/browser` installed by `bench:real:install`, as users run it, or on Chromium through each project's own browser project (`--mode=native-dom,chromium`). It reports pass counts and wall time for reference. Check the results for test failures even if the command succeeds. The rotating timing scripts (Chromium, native-dom and an A/A copy of the same build, on the files that pass on both sides, with tree peak PSS) are on the research branch (`research/browser-mode/scripts/perf/`), and the latest numbers are in the [shared baseline](#shared-baselines) of 134257f and the root README.

| Project             | Repository and commit            | Runs                                                     |
| ------------------- | -------------------------------- | -------------------------------------------------------- |
| `vuetify`           | vuetifyjs/vuetify `9a5ca3b9`     | the `browser` project of `packages/vuetify`, on Vitest 5 |
| `bits-ui`           | huntabyte/bits-ui `951affd8`     | the `browser` project of `tests`, without retries        |
| `umbraco-ui`        | umbraco/Umbraco.UI `7aa90326`    | the root browser tests (Lit)                             |
| `bootstrap`         | twbs/bootstrap `ace67b72`        | `js/tests`, without `collapse.spec.js`                   |
| `preact`            | preactjs/preact `05d9e9bf`       | the `1 (chromium)` project                               |
| `vueuse`            | vueuse/vueuse `6680e578`         | the `browser (chromium)` project, in its own checkout    |
| `base-ui-solid`     | ZerNico/base-ui-solid `7110af2c` | the `base-ui-solid` and `@base-ui-solid/utils` projects  |
| `trilium-ckeditor5` | TriliumNext/Trilium `11f3e3fe`   | `packages/ckeditor5`, from the `trilium` checkout        |

```sh
pnpm bench:real:setup vuetify bits-ui umbraco-ui bootstrap preact vueuse-browser base-ui-solid trilium
pnpm --filter @native-dom/native-core build:native
pnpm -r --filter @native-dom/runtime --filter @native-dom/vitest build
pnpm bench:real:install
pnpm bench:browser -- --project=preact,vueuse --mode=native-dom,chromium
```

The binding needs the `layout` feature, and the install and binding pass the same checks as `bench:real`'s (a stale install or binding, a debug build); the JSON's `nativeBinding` has the same fields. Each project gets its own copy of the install, with links to its `vitest`, `@vitest/browser-playwright` and `@vitest/browser`, and its own `fsModuleCachePath`. The native-dom configs, `benchmarks/browser-mode-configs/<project>/`, are copied into the checkout before its runs. In Chromium mode each project's Playwright needs its own headless shell revision; `--playwright-browsers=/opt/pw-browsers` links every revision the projects expect to the newest headless shell there, as in a cloud container. Run logs are in `tmp/browser-mode/`.

Vuetify is on Vitest 4.1 at its pin, so its setup script moves it to Vitest 5.1.2 and drops its `@vitest/browser` patch, and its custom commands need the in-process versions in `vuetify-commands.ts`, or every test is skipped. Bootstrap's `collapse.spec.js` recurses until the stack overflows on native-dom, and the whole run never ends, so it is left out in both modes.

`trilium-ckeditor5` runs Trilium's CKEditor 5 plugins (3,337 tests) in the checkout `trilium-client` uses, whose whole-workspace install also provides `katex`, which the math specs import from the client's dependencies. It runs in Compatibility only (`notBenchmarked` in the plan, which the benchmark matrix applies to browser projects too). Its known failures list, at native-dom 24547c2, 46 native-dom gaps (mostly layout and CSS: `view-timeline`, viewBox-only SVG sizing, zero-width characters in monospace text, `max-width: stretch`, `::before`/`::after` boxes, container queries), 3 tests that need CDP `Emulation` commands, and the flaky scrollable bar hold, which runs in place; Chromium passes every test.

#### Comparing native thread limits

If a CI runner is short on memory, try limiting the Rayon and Tokio
thread pools used by Vite's Rolldown binding. Start with both variables
unset in the shell. After the browser setup above, compare these commands
on the same machine.

```sh
pnpm bench:browser -- --project=preact --mode=native-dom \
  --memory --json=preact-default.json
pnpm bench:browser -- --project=preact --mode=native-dom \
  --memory --env=RAYON_NUM_THREADS=1 --env=TOKIO_WORKER_THREADS=1 --json=preact-limited.json
```

Each `--env=KEY=VALUE` applies to the runner and its descendants in every
selected mode. The harness leaves the calling shell unchanged. Use separate
reports for native-dom's browser plugin, Chromium and ordinary DOM mode.
For ordinary DOM suites, `bench:real` and `bench:real:raw` accept the same
`--env` arguments and already sample memory.

On Linux, `--memory` enables the [peak memory sampler](#peak-memory) for
`bench:browser`. Compare `peakPssMB` and `wallMs` across several alternating
runs. Keep worker counts and cache conditions the same. Check the exit code,
test outcomes, retries and unhandled errors before comparing performance.
Save the logs before repeating the same project, mode and run index.

When either variable is set, the JSON report records the effective
`RAYON_NUM_THREADS` and `TOKIO_WORKER_THREADS` values in `threadEnv`,
including inherited settings. The shard merger rejects reports with
different thread settings or sampling intervals. Merge shards from the same
harness only. The merged `pssSamples` counts samples across all shards.

When wiring up another project:

- `nativeDomBrowser()` replaces a project's own `test.environment` unless it names native-dom's, so a config that sets `jsdom` for a jsdom mode still runs on native-dom. Check that one test sees Chromium's `navigator.userAgent`.
- Keep the project's `browser` block in the config the plugin sees: it turns the block off itself, and Solid's Vite plugin defaults the environment to jsdom when `browser.enabled` is missing.
- A testing library that the suite imports as an external CommonJS package loads its own copy of the framework through Node, where Chromium's pre-bundle has one. base-ui-solid needs `@solidjs/testing-library` in `server.deps.inline`, or the components it renders get no delegated events.
- A custom command that starts a Vite server in the worker needs Node's timers: the package's window timers return integer ids, which have no `unref()`.
- A file whose tests never finish takes the whole run with it. Bootstrap's `collapse.spec.js` recurses until the stack overflows, so its counts come from one run per file (`perfile.sh`).

## Own cost

The real-world target in [`docs/design/defaults.md`](https://github.com/Dunqing/native-dom/blob/main/docs/design/defaults.md) ("Performance targets") is on native-dom's own cost, not wall time: Vitest's module loading takes most of the workers' CPU under every DOM and caps the wall-time ratio. A DOM library's own cost is Vitest's environment setup time plus the on-CPU time the library spends itself, both summed over workers. Test and app callbacks that the library runs from its timers, microtasks and event dispatch count for their own code, not the library's.

Every run reports the first part: `environmentMs` is the sum of Vitest's per-file `environmentLoad` (loading the environment module and its `setup`), printed as "env med" and kept in the JSON summaries. `--own-cost` adds the second. After the timed runs of each suite, the harness runs it once more per environment (`--own-cost-runs=N` for more, alternating as the timed runs do) with `NODE_OPTIONS="--cpu-prof --cpu-prof-dir=..."` and `src/realworld-cpu-prof-exit.cjs` preloaded, which exits workers on the SIGTERM Vitest's forks pool stops them with, so they write their profiles. A Vitest worker would otherwise start exiting by itself once its last file ends and lose its profile when that SIGTERM lands mid-write, so the preload keeps it alive until the SIGTERM, holds back the SIGKILL Vitest sends after it (and its 5.1 watchdog's) while the profile is written, and marks each Vitest worker in the profile directory. `src/realworld-own-cost.ts` waits for the marked workers to exit, then reads the profiles of the processes that ran test files (the marked workers, or for Jest those with jest-runner's `runTestInternal` frame), fails the run if a marked worker wrote none, and sums, per environment:

- `workerCpuMs`: every sample except `(idle)`;
- `domCpuMs`: samples whose nearest JavaScript frame is the DOM library's, outside environment setup, whose time is already in `environmentMs`. Native code reached through a binding, and Node builtins, count for the JavaScript frame that called them, so the library's napi calls count and a user callback's `Math.sqrt` does not. Setup awaits module loading and the environment's promises, and their continuations run without Vitest's `setupBaseEnvironment` on the stack, so setup is told apart by time: in each worker, from its start, or from a sample under `setupBaseEnvironment`, `loadEnvironment` or `setupVM`, until the first sample under the test runner (`runBaseTests`, `startTests`, `collectTests`, `runFiles`, `runSuite`, `runTest`, `callSuiteHook`). In vm pools (`realmPool`, `vmForks`, `vmThreads`) Vitest calls `loadEnvironment` and then the environment's `setupVM`; once the environment module is cached, `loadEnvironment` takes about 0.1 ms, too short for the 1 ms sampler, so `setupVM` opens the window too. Without it, a realm's per-file setup (the runtime, the `Window` and its globals) counted in `domCpuMs` as well as in `environmentMs` (native-dom t730). The library is the package the environment loads and the closure of its `dependencies`: `@native-dom/vitest`, `@native-dom/runtime` and `@native-dom/native-core` from the suite's install; the harness's `happy-dom`; and the `jsdom` the suite's Vitest resolves;
- `domSelfCpuMs`: the part of `domCpuMs` in the library's own JavaScript frames, without the native code and builtins they call;
- `domStackCpuMs`: samples with a library frame anywhere on the stack, for reference (JSON only). It also counts the event listeners, observer and timer callbacks the library runs, so it charges test and app code to the library;
- `environmentSetupCpuMs` and `domInEnvironmentSetupCpuMs`: all samples, and DOM-library samples, before the runner starts, for reference. The first includes worker startup.

Jest reports no environment time, so for Jest suites the profile measures it. The library's root is the environment package (`@native-dom/jest-environment`, `@happy-dom/jest-environment`, `jest-environment-jsdom`), and its closure stops at Jest's own packages (`jest`, `jest-*`, `@jest/*`), so `jest-environment-node`, `jest-mock` and `jest-util` count for Jest. Samples with a frame of the environment package on the stack, which covers its constructor, `setup` and `teardown` and their async continuations, go whole to `environmentCpuMs`, which stands in for `environmentMs`, as Vitest's setup time counts everything setup does. The test file's own module loading is Jest's either way. jest-worker recycles workers past `workerIdleMemoryLimit` (Mantine sets 512 MB) with SIGTERM and a SIGKILL 500 ms later, too soon for a worker that ran a minute to write its profile, so the preload also defers a SIGKILL that follows a SIGTERM by 30 s in the pool's process; without that, a Mantine run kept the profiles of only the last few workers. Elsewhere `domCpuMs` follows the nearest-frame rule; there is no setup window.

Jest suites are not profiled with `--cpu-prof`. A Jest worker evaluates the app's modules again for each test file, in a new context, so its profile's call tree grows by 1-2 MB per file, and Node loses a worker's `--cpu-prof` profile (and the result of a single inspector `Profiler.stop` at exit) once it passes about 100 MB: Mattermost's workers wrote none. `src/realworld-jest-cpu-prof.cjs`, preloaded after `src/realworld-cpu-prof-exit.cjs`, profiles Jest's workers and main process through the inspector instead, writes a chunk every 20 s (`NATIVE_DOM_CPU_PROF_ROTATE_MS`) and the last one on exit, and marks each worker in the profile directory. Every chunk of a marked worker counts, even one whose samples missed jest-runner's frames, and a marked worker that wrote no chunk fails the run as a lost Vitest profile does. `--jest-shards=N` runs each profiled run of a Jest suite as N consecutive Jest `--shard` runs, combined into one (wall times and failures summed), so each worker profiles fewer files; the timed runs are not sharded.

Own cost is the median `environmentMs` of the timed runs plus the median `domCpuMs` of the profiled runs, and the profiled runs do not count toward wall times. Garbage collection samples carry no stack, so no DOM library is charged for them. The profiler slows the profiled runs, so their wall times are not timings. Profiles are deleted after they are read; `--keep-profiles` keeps them under `tmp/realworld/cpu-prof/`. `--save-profiles=<dir>` copies the first passing profiled run of each environment to `<dir>/<suite>-<dom>/` for flamegraphs; `pnpm benchmark --save-profiles=<dir>` does so for the first round's project-pool sides, under `<dir>/<side>/`. The JSON report puts the profiled runs and the per-suite summaries under `ownCost`, and the text output prints an own-cost table. Tests that fail only under the profiler, such as Mattermost's timing-sensitive ones, are printed as a warning and listed in the run's `failedTests`, and the run still counts and the next environment still runs: the timed runs establish which tests pass. A profiled run fails when it crashes or a test worker's profile is lost or can't be read (cut short, for example), since its DOM time would be missing from own cost. Its profiles are kept and still analyzed: when any worker's profile is readable, the run is reported with `"failed": true` and its environment's own cost is marked failing. A failed profiled run stops a single-environment pass and ends its environment's profiled runs in a comparison; the runs before it are still reported. In a comparison, an environment whose timed runs failed still gets its profiled runs, reported with `"failed": true`, when those runs failed only on tests: the run did the suite's whole work, so its profile measures it. It gets none when a timed run crashed (killed by a signal, unhandled errors, or a non-zero exit with no failing test), ran the wrong environment, or had a test or hook time out, since a timeout spends its time waiting on whatever hung and skips the rest of its hook's tests; the harness prints the reason. A profiled run of such an environment that crashes or times out is reported as failed and ends its profiled runs. An unreadable profile of another process, such as Vitest's main process, is skipped with a warning and listed in the run's `unreadableProfiles`.

`bench:real:guard` prints an own-cost table for reports that have it: each suite's own cost per environment, the happy/native and jsdom/native ratios, and the gap to `ownCostTarget.minHappyNativeRatio` in `realworld-baselines.json` (4x): how much native-dom's own cost must fall to meet it. The target is aspirational and the guard does not fail on it; the wall budgets remain the regression gate.

```sh
pnpm bench:real:raw -- --suite=tanstack-solid-query --compare --runs=3 --warmup=1 --own-cost --json=/tmp/realworld.json
pnpm bench:real:guard -- --report /tmp/realworld.json --suite tanstack-solid-query
```

## tldraw

The `tldraw-editor` and `tldraw-ui` suites (extended tier) run tldraw at commit `9a831f6d`. Both packages use jsdom by default; the harness overrides it with `--environment` for each DOM.

```sh
pnpm bench:real:setup tldraw
```

- `tldraw-editor` runs `packages/editor`. Three `TLLocalSyncClient.test.ts` tests spy on `window.alert`, which happy-dom does not define, and are known failures; native-dom and jsdom pass them.
- `tldraw-ui` runs `packages/tldraw` scoped to `src/test/ui`. One `menuPaste.test.tsx` test expects `navigator.clipboard.read` to be undefined, as in jsdom, and is a known failure. Four test files assign `navigator.clipboard`, which happy-dom defines with a getter only, and fail to load on happy-dom, so runs that include happy-dom leave them out.

```sh
pnpm bench:real:raw -- --suite=tldraw-editor,tldraw-ui --compare --runs=3 --warmup=1 --json=/tmp/native-dom-realworld.json
pnpm bench:real:guard -- --report /tmp/native-dom-realworld.json --suite tldraw-editor,tldraw-ui
```

## Nuxt UI and TanStack Query

`nuxt-ui` runs nuxt/ui at `657697d` and only its `vue` test project, which uses happy-dom upstream, so it compares native-dom with happy-dom. Its snapshots were recorded under happy-dom; the snapshot tests native-dom fails, mostly from deliberate serialization differences, are listed in `benchmarks/realworld-known-failures/nuxt-ui.json`. `tanstack-react-query` and `tanstack-solid-query` run TanStack/query at `635aad6` and compare all three environments, with typecheck turned off.

```sh
pnpm bench:real:setup nuxt-ui tanstack-query
```

## Element Plus and Reka UI

`element-plus` runs element-plus/element-plus at `d97102f4`, and `reka-ui-core` runs unovue/reka-ui at `0f0dfe60` in `packages/core`. Both use jsdom by default and Vitest 5, and compare all three environments.

```sh
pnpm bench:real:setup element-plus reka-ui
```

Their `knownFailures` list native-dom's and happy-dom's failures at those commits; jsdom passes every test. `element-plus` also excludes the select and autocomplete test files, which pin happy-dom in a docblock and would run it under every label, and, in runs that include happy-dom, the avatar and image test files, whose image mock fails in an `afterAll` hook on happy-dom.

## antd, Lexical, VueUse and Mantine

These suites are in the extended tier. Each is pinned to a commit, installed with its own lockfile and `--ignore-scripts`, and runs on Vitest 5 except Mantine, which runs on Jest 30.

| Suite     | Repository and commit            | Runs                                                        | Environments |
| --------- | -------------------------------- | ----------------------------------------------------------- | ------------ |
| `antd`    | ant-design/ant-design `2e65ea2e` | its Vitest config (`vitest.config.ts`)                      | all three    |
| `lexical` | facebook/lexical `b753a6ad`      | the `unit` project, through a config in `realworld-configs` | all three    |
| `vueuse`  | vueuse/vueuse `6680e578`         | the `unit` project, through a config in `realworld-configs` | all three    |
| `mantine` | mantinedev/mantine `49e2bcbf`    | every Jest test, `--testEnvironment` per environment        | all three    |

```sh
pnpm bench:real:setup antd lexical vueuse mantine
```

- happy-dom's failures in `antd`, `lexical`, `mantine`, `element-plus`, `reka-ui-core` and `tldraw-ui` are known failures in `benchmarks/realworld-known-failures`, in groups whose reason starts with "fails on happy-dom" and whose `doms` is `["happy-dom"]`, so a comparison runs the same tests in all three environments and a native-dom-only run still runs them. Lexical's happy-dom runs take about five times native-dom's wall time, and `LexicalElementNode.test.tsx` crashes happy-dom's worker with a V8 fatal error (a `WeakRef` check, Node 22) after its tests pass, so it is in lexical's `excludedFiles` for runs that include happy-dom.
- `lexical` leaves out `packages/lexical-y`, which pins jsdom in docblocks, and `packages/lexical-devtools`, which needs the tsconfig WXT generates in a postinstall step. Vitest's `--exclude` does not reach projects, so the config sets both. Eight `DateTimeComponent.test.tsx` tests depend on the date and fail on jsdom too ("expected a day to pick"); they are known failures in every environment.
- `antd` runs ant-design's Vitest port of its Jest suite, which leaves out the demo, image, a11y and node tests and the files not yet ported: 202 files and 2011 tests, the same in every environment. `antd` installs with npm (`--before` the pin's date, as the repository has no lockfile). `timeline/__tests__/semantic.test.tsx` never finishes on happy-dom 20.9, so it is in `excludedFiles` for runs that include happy-dom.
- MUI and Ariakit were removed on 2026-12-16. MUI's tests choose what to run by the DOM (about 590 skip under jsdom through `isJsdom()`, which reads the user agent), so no two DOMs ran the same tests; Ariakit had no jsdom command. Benchmark and Compatibility runs cover the same suites, except those the plan's `notBenchmarked` lists with a reason: `trilium-client` runs in Compatibility only until its results have held for a while.
- `mantine` is a Jest suite (`runner: "jest"`). Native-dom runs use `@native-dom/jest-environment` from the install, linked next to the suite's `jest-environment-node`, and jsdom runs use the suite's `jest-environment-jsdom`. happy-dom runs use `@happy-dom/jest-environment`, which `bench:real:install` installs into `$NATIVE_DOM_REALWORLD_ROOT/.happy-dom-jest-install` at the version of the harness's happy-dom; each Jest suite gets a hard-linked copy with links to its own Jest packages, the environment's peer dependencies. Known failures are skipped with Jest's `--testNamePattern`, whose names join describe blocks and titles with spaces, and `excludedFiles` are path regexps passed as `--testPathIgnorePatterns`. Jest prints no Vitest phases or setup profiles, so the env columns of the timed runs are empty; `--own-cost` measures environment time from the profiles instead (see [Own cost](#own-cost)).

### React Hook Form, Radix UI, TipTap and Svelte

These suites are in the extended tier and cover a form library, a headless component library, a rich-text editor and a UI framework's own runtime tests. Each is pinned to a commit and installed with its own lockfile and `--ignore-scripts`.

| Suite             | Repository and commit                      | License | Runs                                                                              | Runner, setup                                               | Environments |
| ----------------- | ------------------------------------------ | ------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------ |
| `react-hook-form` | react-hook-form/react-hook-form `6d23cafa` | MIT     | the `Web` Jest project (`TEST_ENV=web`), 134 files, 2012 tests                    | Jest 30.4; jest-fixed-jsdom upstream                        | all three    |
| `radix-ui`        | radix-ui/primitives `0c576f6a`             | MIT     | the `unit` project, through a config in `realworld-configs`, 51 files, 1204 tests | Vitest 4.1 moved to 5.1.2; jsdom upstream                   | all three    |
| `tiptap`          | ueberdosis/tiptap `9d52ccb7`               | MIT     | the package tests, 277 files, 2619 tests                                          | Vitest 5.0.5 (vite-plus's `vp test`); happy-dom 21 upstream | all three    |
| `svelte`          | sveltejs/svelte `a096d546`                 | MIT     | its own tests through a config in `realworld-configs`, 50 files, 8805 tests       | Vitest 4.1 moved to 5.1.2; jsdom upstream (docblocks)       | all three    |

```sh
pnpm bench:real:setup react-hook-form radix-ui tiptap svelte
```

- `react-hook-form` hoists Jest's packages (`publicHoistPattern`) in the harness copy, so the native-dom and happy-dom Jest environments find their peers under pnpm's isolated layout. Its jsdom runs use the project's own `jest-fixed-jsdom`, jsdom with Node's `fetch`, `Blob` and `FormData`. Of its native-dom failures, eight come from `FormData.append` storing a string for a `Blob` under `@native-dom/jest-environment`, and five dispatch `submit` at a button, which Chromium and native-dom don't propagate to the form.
- `radix-ui` leaves out the `rsc` project, which runs in node. native-dom supports `inert`, as Chromium does, which two tests written for jsdom don't expect.
- `tiptap` runs `vitest` itself at the version vite-plus bundles, which the setup script adds to the root with jsdom 27.4 for the jsdom runs. It runs happy-dom with its own happy-dom 21 (`ownHappyDom`). Most of its native-dom failures expect hex colors that CSSOM serializes as `rgb()`. On jsdom, which isn't the project's DOM, 43 tests fail for missing `ClipboardEvent`, `DragEvent` and `DataTransfer` and `androidDelete.test.ts` is excluded for uncaught errors from ProseMirror's `getClientRects` calls.
- `svelte` runs its runtime, hydration, SSR, CSS and motion suites, which pick jsdom in docblocks upstream, in the harness's environment: the setup script turns those docblocks into a `// native-dom-realworld: dom` marker that the config reads, and the compiler, parser and other suites stay on node, as upstream. The config leaves out `runtime-xhtml`, which pins its own jsdom-based environment, and the `runtime-browser` tests, which drive Playwright's browsers. Most of its native-dom failures are transitions that see the `inert` attribute Svelte sets on outroing elements, which jsdom lacks.

Their known failures are in `benchmarks/realworld-known-failures/<suite>.json`, grouped by reason: Chromium-correct, needs layout, test or environment issue, or native-dom bug, and happy-dom's or jsdom's own failures scoped with `doms`.

### Applications

The suites above are libraries. The `apps` tier holds large open-source applications, whose tests exercise app code, routing, stores and many components together. They run only when named with `--suite` or selected with `--apps`, so `bench:real`, `--extended` and `--ecosystem` select the same suites as before. The harness clones them at test time; nothing is vendored.

| Suite            | Repository and commit             | License                             | Runs                                                            | Runner, setup                                              | Environments          |
| ---------------- | --------------------------------- | ----------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- | --------------------- |
| `gitbutler`      | gitbutlerapp/gitbutler `996a89a6` | FSL-1.1-MIT                         | `apps/desktop` (Svelte 5), 56 files, 454 tests                  | Vitest 3.2 moved to 5.1.2; jsdom upstream; Node 24.23      | all three             |
| `directus`       | directus/directus `d1ce52c6`      | MSCL-1.0-GPL                        | `app` (Vue 3), 407 files, about 118,900 tests                   | Vitest 4.1 moved to 5.1.2; happy-dom 21 upstream           | all three             |
| `mattermost`     | mattermost/mattermost `6ef31b4b`  | Apache-2.0 (`webapp/`)              | `webapp/channels` (React 19), 1376 files, 18,657 tests          | Jest 30.5; jsdom upstream                                  | native-dom, jsdom     |
| `n8n`            | n8n-io/n8n `0aa1436b`             | Sustainable Use License             | `packages/frontend/editor-ui` (Vue 3), 1654 files, 27,945 tests | Vitest 5.0.1; jsdom upstream                               | all three             |
| `element-web`    | element-hq/element-web `2673d3f7` | AGPL-3.0 or GPL-3.0 (or commercial) | `apps/web` unit tests (React 19), 813 files, 8475 tests         | Vitest 5.1.2; happy-dom 21 upstream                        | all three             |
| `chatwoot`       | chatwoot/chatwoot `829c3ab2`      | MIT (outside `enterprise/`)         | `app/javascript` (Vue 3), 603 files, 5660 tests                 | Vitest 3.0 moved to 5.1.2, Vite 6.4 to 7.3; jsdom upstream | all three             |
| `trilium-client` | TriliumNext/Trilium `11f3e3fe`    | AGPL-3.0-or-later                   | `apps/client` (Preact), 790 files, 10,657 tests                 | Vitest 5.1.2; happy-dom 21 upstream                        | native-dom, happy-dom |

Set them up with:

```sh
pnpm bench:real:setup gitbutler directus mattermost n8n element-web chatwoot trilium
```

Their setup scripts in `benchmarks/realworld-setup` install each app with its own lockfile and `--ignore-scripts`, and run the steps its tests need:

- `gitbutler` and `directus` move Vitest to 5.1.2 in their `pnpm-workspace.yaml` catalogs, as only Vitest 5 is supported, and build the workspace packages the app imports from their output. GitButler's `devEngines` makes its pnpm run the tests on Node 24.23, which it downloads; Directus asks for Node 26 but its app tests run on Node 22, so the install turns `engine-strict` off.
- `n8n` and `element-web` have git-hosted dependencies (wa-sqlite; matrix-js-sdk and element-call's ESLint plugin), which their lockfiles fetch as tarballs from `codeload.github.com`. The cloud container's proxy refuses those tarballs (HTTP 403) for repositories that aren't attached to the session, so `realworld-repos.json` lists each as a dep at the commit the lockfile pins, which `bench:real:setup` clones into `$NATIVE_DOM_REALWORLD_ROOT/deps`, and the setup script points the dependency at that directory (`file:`) in the harness copy. matrix-js-sdk is built first, as a git-hosted install's `prepare` script would. n8n installs only the editor and the workspace packages it imports, with `engine-strict` off (it asks for Node 26), and builds them; Element Web builds its workspace packages with its `test:unit:prepare` target.
- `mattermost` installs with npm 11.6.2, whose lockfile format it uses, with `engine-strict` off (it pins Node 24.11.1), then runs its postinstall, which applies its `patch-package` patches and builds the platform packages.

Notes on each suite:

- `gitbutler` leaves out 15 files that fail to load under every DOM: 14 import emojibase-data's JSON through Node without an import attribute, and one calls `vi.mock` outside the module's top level, which Vitest 5 rejects. Every remaining test passes in all three environments.
- `directus` runs happy-dom with its own happy-dom 21 (`ownHappyDom`). Its `test.dir` is the repository root, so its `excludedFiles` globs start with `app/`. Four files are excluded because their one failing test is named `Mount component`, a name 46 files share, so skipping it by name would skip it everywhere; one more is excluded on jsdom, where ProseMirror throws an uncaught error. `login.test.ts` is excluded everywhere: on native-dom, as in Chromium, `(width >= 28.125rem)` matches and public-view starts loading its async shader, which happy-dom 21 doesn't; the tests don't await it, so on vm pools (realmPool) the import rejects after Vitest strips the finished file's context. Excluding it from every side keeps the test sets equal. Its known failures are in `benchmarks/realworld-known-failures/directus.json`.
- `mattermost` maps the config's `testEnvironmentOptions.url` for native-dom, whose Jest environment reads `nativeDom.url`. It has no happy-dom command: `@happy-dom/jest-environment` 20.9.0 fails 8343 of 18,512 tests in 896 of 1371 files (no `window.alert` or `Notification`, and console errors that the project's setup turns into failures). Two AppsForm tests run in place (`runInPlace`): their act() warnings move to the next test when one is skipped. `syntax_highlighting_large_input.test.ts` is excluded: its tests are CPU time budgets, which fail under load in either environment. jsdom passes every other test. `--own-cost` measures it with Jest's rotating in-process profiles (see [Own cost](#own-cost)); its profiled runs take 10 to 13 minutes per environment. Its native-dom workers peak at about 8.6 GB of PSS against jsdom's 5.4 GB, so give it a 16 GB machine.

- `n8n` leaves out `Canvas.test.ts`, which pins jsdom in a docblock. Under happy-dom it also leaves out `ExpressionOutput.test.ts` and `ParameterInput.test.ts`: happy-dom 20.9's `MutationObserver` reads private fields on `this` and throws when CodeMirror calls it through a Vue proxy, an unhandled error that fails the run. On vm pools, `realmPool` included, it needs Node 24.9 or later: the design system's `sanitize-html` is CommonJS and `require()`s the ES-module-only `htmlparser2`, which Vitest's vm loader supports only from that version. Its known failures are in `benchmarks/realworld-known-failures/n8n.json`.
- `element-web` runs the "unit" project of `apps/web` through `benchmarks/realworld-configs/element-web/vitest.native-dom.config.ts`. Upstream, the project's environment is node and 697 files pick happy-dom in a docblock, which would override the harness's environment, so the setup script turns those docblocks into a `// native-dom-realworld: dom` marker; the config runs the marked files in the harness's environment and the other 116 on node, and leaves out the two files that pin jsdom. It runs happy-dom with its own happy-dom 21 (`ownHappyDom`). Under jsdom, `EditWysiwygComposer.test.tsx` loops until React's update-depth limit and then exits the worker, which ends the run, so the config leaves it out under jsdom only. Some files set happy-dom options in a docblock, which only happy-dom reads; three of them fail elsewhere because of it (a document URL, a user agent). Its known failures are in `benchmarks/realworld-known-failures/element-web.json`.
- `chatwoot` runs with `TZ=UTC`, as its test script does. The setup script moves Vitest to 5.1.2 and Vite, which its `pnpm.overrides` pins, to 7.3.3, the Vite Vitest 5 needs. 41 tests fail on its own jsdom after that move, mostly `vi.fn` mocks called with `new`, which Vitest 4 and later reject; they are known failures in every environment, and `conversation/actions.spec.js` is excluded for the unhandled rejection the same change causes. `clipboard.spec.js` is excluded under happy-dom, where it fails to load. Most native-dom failures redefine `window.location` or assign `document`, which Chromium makes non-configurable or getter-only; the `document` ones run in place, since which test hits it depends on the tests before it. Its known failures are in `benchmarks/realworld-known-failures/chatwoot.json`.
- `trilium-client` runs Trilium Notes' client from the `trilium` checkout, which installs the whole workspace with its lockfile; the client's tests import the other packages from source, so nothing is built. It runs happy-dom with Trilium's own happy-dom 21.0.4 (`ownHappyDom`); on the harness's happy-dom 20.9, which lacks `checkVisibility`, 415 tests fail. jsdom has no command: the project tests on happy-dom, and the 16 files that pin jsdom in a docblock are left out, as is `shortcuts.spec.ts`, which assigns `window.document`. Every other test passes on happy-dom. Of native-dom's 157 known failures, 68 are test issues, mostly Trilium's Highlight API stub, which a real `CSS.highlights` (as in Chromium) rejects, and calls to `window.happyDOM`; the rest match Chromium 159: CSS serialization, `[LegacyUnforgeable]` `location` members, iframes that really load, animation frames after a `setTimeout(0)`, and focus refused in a hidden submenu. Its known failures are in `benchmarks/realworld-known-failures/trilium-client.json`. It runs in Compatibility only (`notBenchmarked` in `benchmarks/benchmark-plan.json`).

The known-failure files group each app's native-dom failures into native-dom gaps, Chromium behavior the tests' expectations differ from, and tests calibrated to jsdom or happy-dom, each checked against Playwright's Chromium 158.

One candidate was not wired up: Apache Superset's frontend (React, Jest 30, about 1675 files at `8a993124`) installs, but its Jest workers grow to 4-6 GB under jsdom as well as native-dom, and the kernel killed them in a 16 GB container; it would need sharding or `--workerIdleMemoryLimit`, and a wrapper for its jsdom subclass, which adds `fetch` and a `MessageChannel` polyfill.

### JSON reports

`--json=<path>` writes the JSON report to that file, resolved against the directory the command started in, and prints only where it went. Bare `--json` prints the report on stdout, but under `pnpm --filter` the output also carries pnpm's banner and any error lines, so a redirected file isn't valid JSON; use `--json=<path>`. The report holds each run (`results`), per-suite summaries, the binding, the checkouts and, when given, `runnerArgs`.

### Runner arguments

`--runner-arg=<argument>` passes one extra argument to the suite's runner, Vitest or Jest, in every run of the invocation (warmups, timed and `--own-cost` runs). Repeat it for several, as in `--runner-arg=--maxWorkers=2 --runner-arg=--logHeapUsage`. The report records them under `runnerArgs`, at the top and on each run.

`--pool=<threads|forks|vmThreads|vmForks>` sets Vitest's pool for every side of the run; the vm pools also copy, in the happy-dom and jsdom environments (`src/vm-pool-globals.ts`), the Node globals the vm context lacks (`BroadcastChannel`, `WritableStream`, ...). With `vmThreads` or `vmForks`, native-dom runs in realm mode (`docs/design/realm-mode.md`) and happy-dom and jsdom run on Vitest's vm pool. The sides of a realm comparison are `--dom=native-dom` (default), `--dom=native-dom --pool=vmThreads` (realm), `--dom=happy-dom --pool=vmThreads` and `--dom=jsdom --pool=vmThreads`.

### Eligibility sweep

`pnpm bench:real:sweep [--suite=a,b] [--sides=native-dom,realm,happy-dom-vm,jsdom-vm] [--out=<dir>]` runs each Vitest suite that has happy-dom and jsdom commands once per side, one run at a time with no warmup, and writes `<out>/sweep.json` (default `tmp/sweep`) and a table of pass/fail and test counts. A suite is eligible for a four-side comparison when every side passes and all report the same total and skipped counts. It reports no timing. Jest suites are out of scope, as realm mode needs Vitest's vm pools.

### Shards

`--shard=i/n` runs only the i-th of n parts of each selected suite's test files, through the runner's own `--shard` (Vitest and Jest split by file), so a large suite can run in n parallel jobs. `bench:browser` takes it too. With `--jest-shards=k`, a profiled Jest run in shard i runs parts (i - 1) * k + 1 to i * k of n * k, so the parts of all shards still cover every file once. The report records `shard` at the top and on each run.

`bench:real:merge -- shard-1.json ... shard-n.json --json=merged.json` combines the n reports into one: test counts and failing tests summed per suite, DOM and run, peak memory the largest shard's, and `shards` in place of `shard`. It refuses a missing or repeated shard. A merged run's wall time is the shards' sum, which is not the time of a run: the guard checks a sharded or merged report only with `--memory-only`.

`pnpm benchmark --suite=<name> --shard=i/n ...` measures one part of a suite on every side, as the Benchmark workflow does for suites with `shards` in the plan, and leaves own cost out. `tsx src/benchmark-merge.ts <out> <part folder>...` merges the parts' result folders into one, report by report, for `benchmark:summary`; it refuses parts with different plans or a missing part, and leaves out a report that some part lacks.

### Paired timing

`bench:real:paired` times two native-dom installs against each other on one machine, for suites short enough to run several times in a CI job:

```sh
NATIVE_DOM_REALWORLD_INSTALL=/tmp/base-install pnpm bench:real:install -- --tarballs=<base tarballs>
NATIVE_DOM_REALWORLD_INSTALL=/tmp/head-install pnpm bench:real:install -- --tarballs=<head tarballs>
pnpm bench:real:paired -- --suite=tanstack-react-query,vueuse --base=/tmp/base-install --head=/tmp/head-install --rounds=5 --json=/tmp/paired.json
```

`NATIVE_DOM_REALWORLD_INSTALL` replaces `$NATIVE_DOM_REALWORLD_ROOT/.native-dom-install`, so two installs share one set of checkouts. Each round runs base, head and head again (the A/A control) in a rotating order, after one warmup round; each install has its own Vitest module cache (or Jest cache directory). A suite is flagged, and the command exits 1, when its median head/base ratio is past `--threshold` percent (default 10), further from 1 than any round's A/A ratio, and on the same side of 1 in every round. native-dom's `docs/design/regression-ci.md` has the calibration.

### Peak memory

Each run records `peakPssMB`, the largest sum of PSS over its process tree (the runner and every worker process it starts), and `peakProcessPssMB`, the largest PSS of one process; the run line prints them as `peakPss=` and `peakProcPss=`, and the summary table the largest over the runs. A separate sampler process (`src/realworld-pss-sampler.mjs`) reads `/proc/<pid>/smaps_rollup` of the harness's descendants every 500 ms (`pssIntervalMs` in the report), from outside the measured processes. It walks `/proc`, which lists processes and not threads, so a process's threads are counted once. Peaks shorter than the interval can be missed. Off Linux the fields are absent.

On Linux, `anonHugePagesAtPeakPssMB` (printed as `anonHugeAtPeak=`) sums
`AnonHugePages` across the processes in the sample with the highest tree
PSS. It can help explain why two runs with similar JavaScript heap usage
have different memory peaks. The kernel reports anonymous transparent
huge pages in full for each mapping, so shared pages may count more than
once. Do not add this figure to PSS or subtract it to estimate savings.
A missing field means the kernel did not report it for every sampled
process. When combining shards, the value comes from the shard with
the highest tree PSS.

### Regression guard

Use JSON output with the guard before treating a result as a regression signal:

```sh
pnpm bench:real:raw -- --suite=nuxt-ui,tanstack-react-query --compare --runs=3 --warmup=1 --json=/tmp/native-dom-realworld.json
pnpm bench:real:guard -- --report /tmp/native-dom-realworld.json
```

Budgets are stored in [`../benchmarks/realworld-baselines.json`](../benchmarks/realworld-baselines.json). They are intentionally broad enough for local machine variance and narrow enough to catch obvious regressions. Each suite has `maxNativeWallMedianMs`, and optionally `minHappyNativeRatio` and `minJsdomNativeRatio`, which fail when happy-dom or jsdom is no longer that many times slower than native-dom. The `baseline*WallMedianMs` fields record the measured medians the budgets came from. The guard also prints each environment's peak PSS (median and largest tree, and the largest process); it fails on memory only for a suite whose budget sets `maxNativePeakPssMB`, against native-dom's median. `--memory-only` checks only failing runs and peak memory, for single runs on shared machines, which say nothing about wall budgets.

## Shared baselines

Performance work compares a change against the main commit it starts from. Each measured main commit gets one baseline file on native-dom's research branch (`research/browser-mode-on-native-dom`), at `research/browser-mode/data/baselines/<main-sha>.json`, named by the full SHA. A change based on a recorded commit reuses that file: it times only its own side, interleaved with one round of the baseline side to confirm the machine matches, instead of timing both sides in full. A number counts as that commit's only if the runtime, native-core and harness it ran are that commit's; a suite measured on another commit goes under `reused` with its own commit, or is left out.

The file is one JSON object:

- `mainSha`, `date`, `task`: the full main commit, the measurement date, and the task that measured it.
- `machine`: `kind` (such as "Claude Code cloud container"), `cpus`, `cpuModel`, `memoryGiB`, and a `note`. Compare only numbers from one machine: the same suites can run 10% faster on another container of the same kind.
- `node`: the Node version, such as `v22.23.5`.
- `binding`: `profile` (`release`), `features` (such as `["stylo"]`), `layout` (whether the build has the layout feature), `bytes`, `md5` of the `.node` file, and `build`, the command that built it.
- `ownCost`: `method` (rounds, timed and profiled runs per side, and the commands, as in [Own cost](#own-cost)), and `suites`, keyed by harness suite name. Each suite has `nativeMs`, `happyMs` and `jsdomMs` (`null` where the suite has no such environment), the `happyNative` and `jsdomNative` ratios, `nativeParts` (`envMs`, `domCpuMs` and the profiled runs' `domCpuMinMs` and `domCpuMaxMs`), `aa` (the native-dom A/A control: `nativeMs` on a second install copy, and `spreadPct`, its difference from `nativeMs` in percent), `rounds`, `timedRunsPerSide`, `profiledRunsPerSide`, and `allRunsPassed`.
- `browserMode`: `method`, `binding` (browser mode needs a build with layout, the default), `suitePins`, and `suites` (`vuetify`, `bits-ui`), each with `nativeMs` (`@native-dom/vitest/browser`), `chromiumMs` (the project's own browser project on Playwright's Chromium), `ratio` (Chromium over native-dom), `aa` as above (with its own `ratio`), `peakPssMB` per side, and `runs` (wall, peak PSS and pass counts of each run). `suites` times the files that pass on both sides; `fullProject` has the same fields for the whole browser project.
- `peakPss`: `method`, and `suites`, each with `nativeMB`, `happyMB`, `jsdomMB`, `aa`, `runsMB` (every run), and an optional `note`: the peak PSS of the harness process tree over one run.
- `reused`: numbers taken from another measurement, each with the commit and method it was measured with.
- `pending`: what this file does not cover yet, and which task will add it.
- `rawData`: the folder with the raw reports.

Record medians, as the harness reports them, and keep the raw reports next to the file, in a folder of the same name.

## Pitfalls

These moved here from native-dom's agent guide with the harness.

- Don't run a full real-world or browser-mode run while native-dom's gate runs on the same machine: the CPU contention makes timing-sensitive tests flake. Run them one after the other.
- A fresh machine has no suites: set them up with `bench:real:setup` and run `bench:real` once. It skips a missing suite ("skip <suite>: missing") and still exits 0, so check the log.
- A single-DOM run stops at the first failing suite, so when several may fail, run them one at a time. A run with more than one DOM (`--compare`, `--dom=a,b`) keeps going past a failing DOM, marks it `failing`, and still exits 1; with `--own-cost` it still profiles a DOM that failed only on tests, not one that crashed or timed out.
- `bench:real:install` wipes the per-suite install copies (`.native-dom-install/suites/<suite>`), so an ad-hoc Vitest run against one needs a harness run of that suite first.
- A fresh native-dom worktree needs `index.js` and `index.d.ts` from a napi build in `packages/native-core` before `bench:real:install --native-dom=<worktree>`.
- A pnpm Jest suite needs its Jest packages hoisted (`publicHoistPattern` `*jest*` in its setup), or the harness can't find `jest-environment-node` or the `@jest/*` peers.
- vite-plus bundles its own Vitest (5.0.5 in TipTap's pin): a setup that runs such a project on plain Vitest adds that version at the root so `pnpm exec vitest` finds it.
- The harness refuses an install that differs from the checkout it was installed from, so the base side of a local A/B needs its own native-dom worktree (built packages, copied binding). Install it with `bench:real:install --native-dom=<worktree>`, or pack it once with `--pack=<dir>` and install with `--tarballs=<dir>`.
- `--known-failures-for` keeps an A/A or single-DOM run on the same tests as the `--compare` run it controls; without it, a run without happy-dom also runs the tests only happy-dom's known failures skip. Compare the test counts (the "known failure entries" line) before bisecting native-dom.
- Two installs of one build can differ by tens of MB of peak PSS (38 MB on VueUse): add a second A/A install before calling a memory gap of that size real. Runs of one install vary too: Vuetify browser mode by about 350 MB, Bootstrap by about 90 MB, Directus by about 500 MB. The first run in a fresh real-world root is about 30% higher; discard it.
- When timing a native-dom commit from before the Stylo-only switch (`411344f`), strip the `bindingFeatures: ["stylo"]` tag from known failures on that side. Its binding has no `stylo` feature, so those entries aren't skipped and the two sides run different tests.
- Suites installed with pnpm 11 keep their packages in its global virtual store, so editing an installed file in place (a Vitest patch) changes it for every install sharing the inode: write a new file and rename it over the original. The workflows turn the global virtual store off.
- In cloud sessions behind a proxy, codeload.github.com tarballs can return 403, so lockfiles that pull git tarballs (n8n, Element Web) can't install as is: clone the repository at the lockfile's pin and point the harness copy at it with a `file:` spec.
