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
pnpm monitor --ref=main                                        # every suite and browser-mode project
pnpm monitor --ref=<sha> --suites=tanstack-solid-query,browser:preact
pnpm monitor --native-dom=/path/to/native-dom [--no-build]     # a local checkout
pnpm monitor --ref=main --resume                               # keep finished entries, run the rest
```

It builds native-dom (the release binding with layout, then the JavaScript packages:
`scripts/build-native-dom.sh`), packs and installs it, sets up each selected checkout
(`bench:real:setup`), runs each entry once on native-dom (`scripts/run-entry.sh`), and writes the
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
  monitor` runs native-dom mode only.
- Background commands stop after 30 minutes unless given a longer timeout: a full run takes about
  two hours, so give it one, or run it under `setsid nohup`.

## Running it in Actions

The [Run](.github/workflows/run.yml) workflow takes a native-dom ref (resolved to a commit first)
and a list of suites (default `all`; `suite:<name>` or `browser:<name>` picks one kind):

```sh
gh api -X POST repos/Dunqing/monitor-native-dom/actions/workflows/run.yml/dispatches \
  -f ref=main -f 'inputs[ref]=main' -f 'inputs[suites]=tanstack-solid-query,preact'
```

One job builds native-dom with layout and packs it (cached by commit); then one job per suite or
browser-mode project sets up its checkout (cached by pin and setup script), installs the packed
packages and runs it once on native-dom. The run summary lists pass counts and wall times; the
JSON reports and logs are artifacts. Wall times are data only: timing is checked on quiet machines,
not in CI.

A `repository_dispatch` of type `native-dom-push` with the payload `{"sha": "<commit>"}` runs every
suite; native-dom will send it on pushes to `main` once it has a credential for it.

## Nightly

[Nightly](.github/workflows/nightly.yml) is tier 2 of native-dom's
[regression CI](https://github.com/Dunqing/native-dom/blob/main/docs/design/regression-ci.md):
every night it runs every suite and browser-mode project on native-dom's `main`, in about 28
jobs grouped by checkout (`src/nightly-plan.ts`; n8n, Mattermost, Element Web and Ariakit split
with `--shard`). Each job runs its entries once (`src/nightly-job.ts`); the jobs of fast suites
also time tonight's build against last night's with an A/A control (`bench:real:paired`). The
summary (`src/nightly-summary.ts`) merges shards, checks unexpected failures and peak memory
(`bench:real:guard --memory-only`) and the paired verdicts, and on an alert fails the run and
comments on the open `nightly-alert` issue. It is not enabled until native-dom is public.

One job runs locally as the workflow does:

```sh
pnpm bench:real:setup tanstack-query
JOB="$(pnpm -s nightly:plan | jq -c '.[] | select(.id == "tanstack-query")')" pnpm -s nightly:job results --base-tarballs=<last night's packed dir>
pnpm -s nightly:summary results
```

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
