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

Node 22 or newer and pnpm 10. Build native-dom first, in a native-dom checkout:

```sh
(cd packages/native-core && pnpm exec napi build --platform --release --features layout)
pnpm exec vp run --filter './packages/*' --filter '!@native-dom/native-core' build
```

Then, here:

```sh
pnpm install
pnpm bench:real:install --native-dom=/path/to/native-dom   # or --tarballs=<dir> from --pack
pnpm bench:real:setup tanstack-query preact                # clone and install checkouts
pnpm bench:real:raw --suite=tanstack-solid-query --dom=native-dom --runs=1 --warmup=0
pnpm bench:browser --project=preact --mode=native-dom
```

Checkouts and installs go under `$NATIVE_DOM_REALWORLD_ROOT` (default `/tmp/native-dom-realworld`);
logs go to `tmp/`. `pnpm bench:real:list` lists the suites, `pnpm bench:real:setup --list` the
checkouts.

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

## Checks

```sh
pnpm check   # format, typecheck, unit tests
```

## Syncing from native-dom

Until the cut-over, native-dom keeps its own copy of the harness, and harness commits made there
are replayed here with `scripts/sync-from-native-dom.sh` (needs `git-filter-repo`).
`NATIVE_DOM_SYNC` records the native-dom commit the harness was last synced to.
