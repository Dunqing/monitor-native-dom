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

## Comparing in Actions

The [Compare](.github/workflows/compare.yml) workflow measures native-dom against happy-dom and
jsdom, and browser mode against Chromium, the way native-dom's README tables are measured. It takes
the same inputs as Run:

```sh
gh api -X POST repos/Dunqing/monitor-native-dom/actions/workflows/compare.yml/dispatches \
  -f ref=main -f 'inputs[ref]=main' -f 'inputs[suites]=all'
```

Each suite or browser-mode project gets its own runner. The runner installs the packed build twice;
the second install is the A/A control. `pnpm compare` warms up each side, then rotates their order
for the rounds in [compare-plan.json](benchmarks/compare-plan.json). Suites record wall time, peak
PSS and own cost for every DOM. Browser projects compare native-dom on `threads` with Chromium.

Every Vitest comparison also runs native-dom with the installed package's `realmPool()`, even when
the project specifies another pool. This side has its own module cache and uses the same test
filters as the baseline. Jest has no Vitest pool. `pnpm compare:summary` shows a separate
`realmPool` row against the same reference runs. The A/A column compares only the two baseline
installs, not different pools: a gap smaller than that column is a tie.
Shared runners are noisier than a quiet machine, and the A/A column shows by how much.

Before adding the realm side, a full run took about 21 runner-hours on 4-vCPU runners and about
4 hours of wall time, bounded by n8n. It runs one round without own cost to stay under GitHub's
6-hour job limit. Runners are free for public repositories. On private 2-vCPU, 7 GB runners n8n
and Mattermost run out of memory.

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
