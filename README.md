# monitor-native-dom

Runs real-world test suites and browser-mode projects on
[native-dom](https://github.com/Dunqing/native-dom), and reports how many of their tests pass.
The harness and its history come from native-dom's `packages/bench` and `benchmarks/`;
[`docs/harness.md`](docs/harness.md) describes it in full.

## What lives where

| What                                | Where                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| Suites (libraries and apps)         | `src/realworld-suites.ts`                                                                   |
| Browser-mode projects               | `src/browser-mode.ts`, configs in `benchmarks/browser-mode-configs/`                        |
| Pins, by full commit                | `benchmarks/realworld-repos.json`                                                           |
| Setup scripts, one per checkout     | `benchmarks/realworld-setup/<checkout>.sh`                                                  |
| Known failures                      | `benchmarks/realworld-known-failures/<suite>.json`, and inline in `src/realworld-suites.ts` |
| Suite configs copied into checkouts | `benchmarks/realworld-configs/<suite>/`                                                     |
| Timing budgets (local only, not CI) | `benchmarks/realworld-baselines.json`                                                       |

happy-dom and jsdom are pinned in `package.json`, at the versions native-dom's pnpm catalog uses.

## Running it locally

Needs Node 22 or newer, pnpm 10, corepack, a Rust toolchain and git; the app suites need up to
about 9 GB of memory (Mattermost) and tens of GB of disk. One command does what the workflow does,
one suite at a time:

```sh
pnpm install
pnpm compatibility --ref=main                                        # every suite and browser-mode project
pnpm compatibility --ref=<sha> --suites=tanstack-solid-query,browser:preact
pnpm compatibility --native-dom=/path/to/native-dom [--no-build]     # a local checkout
pnpm compatibility --ref=main --resume                               # keep finished entries, run the rest
```

It builds native-dom (the release binding with layout, then the JavaScript packages:
`scripts/build-native-dom.sh`), packs and installs it, sets up each selected checkout
(`bench:real:setup`), runs each entry once on native-dom (`scripts/compatibility-entry.sh`), and writes the
JSON reports, a `.meta.json` per entry and `summary.md` to `tmp/monitor/<commit>/`. `--ref`
fetches the commit into `$NATIVE_DOM_REALWORLD_ROOT/native-dom` and builds there, reusing its
Cargo target; the packed build of a clean commit is kept in `$NATIVE_DOM_REALWORLD_ROOT/.packed/`.
The workflow runs the same two scripts, so the two can't drift.

Checkouts and installs go under `$NATIVE_DOM_REALWORLD_ROOT` (default `/tmp/native-dom-realworld`);
run logs go to `tmp/realworld/` and `tmp/browser-mode/`. `pnpm bench:real:list` lists the suites,
`pnpm bench:real:setup --list` the checkouts. The underlying commands run on their own too:

```sh
pnpm bench:real:install --native-dom=/path/to/native-dom   # or --tarballs=<dir> from --pack
pnpm bench:real:setup tanstack-query preact
pnpm bench:real:raw --suite=tanstack-solid-query --dom=native-dom --runs=1 --warmup=0
pnpm bench:browser --project=preact --mode=native-dom,chromium
```

### In a Claude Code cloud container

- The proxy refuses `codeload.github.com` tarballs (HTTP 403), which lockfiles use for git-hosted
  dependencies. `realworld-repos.json` lists those as `deps`, which `bench:real:setup` clones under
  `$NATIVE_DOM_REALWORLD_ROOT/deps` and the setup scripts install with `file:` specs (n8n's
  wa-sqlite, Element Web's matrix-js-sdk and element-call ESLint plugin). A new suite with git-hosted
  dependencies needs the same.
- `--ref` clones native-dom through the session's git proxy, so native-dom must be attached to the
  session (or pass `--native-dom=` with a checkout).
- Chromium mode (`bench:browser --mode=chromium`) needs each project's Playwright revision; pass
  `--playwright-browsers=/opt/pw-browsers` to link them to the preinstalled headless shell. `pnpm
  compatibility` runs native-dom mode only.
- Background commands stop after 30 minutes unless given a longer timeout: a full run takes about
  two hours, so give it one, or run it under `setsid nohup`.

## Compatibility in Actions

The [Compatibility](.github/workflows/compatibility.yml) workflow takes a native-dom ref (resolved to a commit first)
and a list of suites (default `all`; `suite:<name>` or `browser:<name>` picks one kind):

```sh
gh api -X POST repos/Dunqing/monitor-native-dom/actions/workflows/compatibility.yml/dispatches \
  -f ref=main -f 'inputs[ref]=main' -f 'inputs[suites]=tanstack-solid-query,preact'
```

One job builds native-dom with layout and packs it (cached by commit); then one job per suite or
browser-mode project sets up its checkout (cached by pin and setup script), installs the packed
packages and runs it once on native-dom. The run summary lists pass counts and wall times; the
JSON reports and logs are artifacts. Wall times are data only: timing is checked on quiet machines,
not in CI.

A `repository_dispatch` of type `native-dom-push` with the payload `{"sha": "<commit>"}` runs every
suite; native-dom will send it on pushes to `main` once it has a credential for it.

## Benchmarking in Actions

The [Benchmark](.github/workflows/benchmark.yml) workflow measures native-dom against happy-dom,
jsdom and Chromium on **Node 26**. It runs daily at **04:00 Singapore time** (20:00 UTC the previous day)
on native-dom's `main`, with all planned suites and browser projects, including `realmPool()`
for Vitest. The optional matched `vmForks` runs and log uploads are off by default.
GitHub may queue scheduled runs. To start a run manually:

```sh
gh api -X POST repos/Dunqing/monitor-native-dom/actions/workflows/benchmark.yml/dispatches \
  -f ref=main -f 'inputs[ref]=main' -f 'inputs[suites]=all'
```

Each suite or browser project gets its own runner and two installs of the same packed build.
Open a finished job's **Project results** step or its job summary without waiting for other
projects. Its `benchmark-<kind>-<name>` artifact includes Markdown and raw JSON. Even a failed
job reports partial measurements when available. The final **Summary** combines all projects.
Expand the details below each table for pass counts, timing ranges, own cost, peak memory and A/A.

The [benchmark dashboard](https://monitor-native-dom.void.app/) shows each project as it finishes
and separates project-pool, `realmPool`, Chromium, and optional `vmForks` comparisons. It opens on
the newest active run with a published result, then defaults to the latest full matrix when no run
is active. The run selector keeps previous results accessible. Active runs refresh about once a
minute, and the page links back to the Actions run and measured revision.

Void builds the static `dashboard/` site on pushes to `main` via the GitHub App, without a deploy
secret. After each project, a separate job uses the built-in GitHub token to publish only derived
measurements and job status to `benchmark-data/results.json`. Benchmark runners have read-only
repository permissions. The final summary archives the results and marks the run complete. The
feed keeps 14 full and 5 targeted runs and refreshes independently of site deploys. Branch and tag
benchmarks other than native-dom `main` are available in Actions but aren't published to this feed.

The dashboard shows changes in wall time and peak memory against the latest earlier report from a
matched run of a different native-dom revision. It requires the same project pin, setup, runner
identity (including exact Node version), workload, comparison, and round plan, and at least two
valid timing rounds and matching A/A measurements in each run. A delta is shown only outside both
A/A controls. Old reports and comparisons without their own control have no delta. These are
historical signals, not regression verdicts: separate runners can still vary.

### Paired regression reports

Set the Benchmark workflow's optional `baseline` input to a native-dom ref to compare it against
`ref` on the same runner. `suites: all` selects only TanStack React Query and Lexical in this mode;
for another selection, use regular suites, not browser projects or `vmForks`:

```sh
gh workflow run benchmark.yml --repo Dunqing/monitor-native-dom --ref main \
  -f ref=main -f baseline=<base-sha> -f suites=suite:tanstack-react-query
```

Each selected suite uses one warmup and five measured rounds, rotating base, head, and a second
head install (A/A). The job summary marks a **possible regression** only when head is slower in
every measured round and the median slowdown exceeds both 10% and the largest A/A swing. Failed or
mismatched runs yield no verdict. Possible regressions are informational, not job failures; paired
results are in Actions and do not replace the ordinary dashboard feed. A cold run builds both
revisions and costs 18 suite executions per selected entry. There is no additional schedule.

The summary separates four questions:

- **Project pool:** how do the DOMs compare with the suite's worker settings? The baseline
  does not force a Vitest pool, worker count or isolation mode. It is not an untouched upstream
  command. We select the environment, test subset, exclusions, reporters and module cache. Some
  [suite configs](benchmarks/realworld-configs) also select one project or disable non-test work
  such as type checking. Jest suites appear here without a Vitest pool.
- **Matched reuse:** set the optional `vm-forks` workflow input to `true` (`--vm-forks` locally)
  to run each available DOM with Vitest `vmForks`. This adds up to three warmups and three timed
  runs per round of a Vitest suite, without CPU profiles. Some suites cannot run in VM contexts.
  Use selected suites rather than `all` to avoid the job time limit.
- **End-to-end:** every Vitest suite also runs native-dom with `realmPool()` against the
  project-pool reference runs. This measures the DOM and worker strategy together, not just DOM speed.
- **Browser mode:** native-dom on `threads` and `realmPool()` each run against the project's
  Chromium configuration with [project-specific adaptations](src/browser-mode.ts) and common exclusions.
  VueUse's timed comparison excludes the IndexedDB integration and WebSocket fake-timer test files
  in all three modes. The standalone `bench:browser` command still runs those files. For regular
  suites, the benchmark applies the union of applicable known-failure names to all sides; entries
  marked `runInPlace` still run and can make a comparison invalid.

`pnpm benchmark` uses a separate module or Jest cache for each side and the same suite-wide
known-failure filters for warmup and measurement. Vitest's results cache is disabled so earlier
failures and durations cannot reorder later runs. It rotates individual environments, not groups.
Round zero warms each side once and is not timed in the summary. The [plan](benchmarks/benchmark-plan.json)
uses five measured rounds for smaller suites and browser projects. Expensive suites run one or two;
n8n runs once without warmup or CPU profiles to stay within the six-hour job limit.

`pnpm benchmark:summary` reports wall medians and ranges, median peak PSS where available and
separately profiled own cost. A/A compares only the two baseline installs; treat gaps comparable
to this noise as ties. A single round cannot establish a repeatable speedup.
Ratios require complete, passing runs and matching test counts. Vitest also compares a digest of
test files, full names and outcomes, independent of execution order. Jest checks counts only.
Each entry finishes all timed rounds before collecting CPU profiles in separate `-profile.json`
files. Profiles must match the timed workload, pools, project revision and native build. Own cost
requires setup time from every timed Vitest run; only Jest uses profiled setup CPU. Missing or
failed profiles suppress the own-cost ratio, not the wall comparison. The summary flags damaged
artifacts and keeps unrelated comparisons. Reports without the per-entry plan retain raw metrics
but no ratios. Use a fresh output directory for each comparison.

While native-dom is private, both workflows need a `NATIVE_DOM_TOKEN` secret: a fine-grained token
with read access to native-dom's contents. The packed build passes between jobs through the cache,
not an artifact, and logs are uploaded only when `upload-logs` is set, since anyone can download a
public repository's artifacts. That only lowers the exposure: job logs are public and hold
native-dom's test output, and a workflow in a pull request from a fork can read the cache once a
maintainer approves it to run. Once native-dom is public, the secret can go.

## Checks

```sh
pnpm check   # format, typecheck, unit tests
```

## Syncing from native-dom

Until the cut-over, native-dom keeps its own copy of the harness, and harness commits made there
are replayed here with `scripts/sync-from-native-dom.sh` (needs `git-filter-repo`).
`NATIVE_DOM_SYNC` records the native-dom commit the harness was last synced to.

The cut-over (native-dom's `docs/design/ecosystem-harness.md`, phase 2) still needs:

- a final sync, then deleting the harness from native-dom (`packages/bench/src/realworld*`,
  `browser-mode.ts`, `happy-dom-vitest-environment.ts`, `benchmarks/realworld-*`,
  `benchmarks/browser-mode-configs`, `scripts/check-realworld-baseline.mjs`, the `bench:real*` and
  `bench:browser` scripts, and the `vite.config.ts` ignores of the configs);
- pointing native-dom's docs at this repository: AGENTS.md (expensive suites and the real-world
  gotchas), `docs/migration.md` (built from the known-failure lists), `docs/design/defaults.md`,
  `docs/contributing.md`, `docs/options.md`, `code-structure.md`, `stylo-servo-gaps.md`, and the
  bench README's real-world sections;
- for CI: read access to native-dom while it is private (or it going public), then the push
  trigger from native-dom's CI and, if wanted, a commit status, both with a GitHub App or token;
- a way to run an older native-dom commit against the known failures of its time (`--harness-ref`
  or a `since` field; see the design doc), since this repository's known failures follow
  native-dom's `main`.
