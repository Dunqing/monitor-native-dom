# monitor-native-dom

Runs pinned third-party test suites on [native-dom](https://github.com/Dunqing/native-dom).
[**Benchmark dashboard**](https://monitor-native-dom.void.app/) ·
[Benchmark runs](https://github.com/Dunqing/monitor-native-dom/actions/workflows/benchmark.yml) ·
[Compatibility runs](https://github.com/Dunqing/monitor-native-dom/actions/workflows/compatibility.yml)

## Checking a native-dom change

For native-dom contributors and agents. Check a branch here in GitHub Actions rather than on your
machine: each suite runs in its own job in parallel, the build is shared, and the run's link is
a result anyone can open. Push the branch to `Dunqing/native-dom` first; the run resolves the ref
to a commit when it starts and prints both in its summary. Dispatching needs `gh` signed in with
write access to this repository.

| Question                                                     | Run                                                                                            |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Does my branch break or fix tests that real suites observe?  | [Compatibility](#compatibility-in-actions) on the suites it reaches                            |
| Is my branch faster or slower than main?                     | Benchmark with `baseline=main`: a [build comparison](#build-comparisons-a-branch-against-main) |
| How does native-dom compare with happy-dom, jsdom, Chromium? | Benchmark without `baseline`; the daily run already covers `main`                              |
| Does it change spec-defined behavior (WPT)?                  | native-dom's own WPT workflow, not this repository (see below)                                 |

```sh
# Pass counts: one job per suite or browser-mode project, on Node 24.
gh workflow run compatibility.yml -R Dunqing/monitor-native-dom --ref main \
  -f ref=<branch> -f suites='suite:vueuse,browser:vueuse'

# Timing: <branch> against main on the same runner, rotated over five timed rounds.
gh workflow run benchmark.yml -R Dunqing/monitor-native-dom --ref main \
  -f ref=<branch> -f baseline=main -f suites='suite:tanstack-react-query,suite:lexical'
```

`--ref main` is the monitor's workflow branch; leave it at `main`. `-f ref=` is the native-dom
branch, tag or commit. Pick the suites the change can reach (`pnpm -s compatibility:matrix all`
lists them); `suites=all` runs all 32 entries for Compatibility, including the large apps, and
TanStack React Query and Lexical for a build comparison. Changes to `requestAnimationFrame`, microtask
checkpoints, timers, or observer and scroll steps also run `suite:element-plus`.

**Watch the run.** `gh workflow run` prints no run id, so take the newest dispatch of the
workflow:

```sh
run=$(gh run list -R Dunqing/monitor-native-dom -w compatibility.yml -e workflow_dispatch \
  -u "$(gh api user --jq .login)" -L 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$run" -R Dunqing/monitor-native-dom --exit-status   # non-zero if a job failed
gh run view "$run" -R Dunqing/monitor-native-dom --web            # the summary page
```

With only the REST API, as in an agent session that refuses `gh run`, poll
`gh api 'repos/Dunqing/monitor-native-dom/actions/workflows/compatibility.yml/runs?event=workflow_dispatch&per_page=1' --jq '.workflow_runs[0] | {id, status, conclusion, html_url}'`
about once a minute. Building native-dom comes first and takes several minutes on a cold cache.

**Read the result.**

- **Compatibility**: the run's summary has one row per entry: status, exit code, passed, failed,
  skipped and total tests, and wall time. A failing job fails the run. The Summary job's log
  prints the same table, for a reader without the web page. A failing job's log lists its
  failing tests by name, and its `results-<kind>-<name>` artifact holds the JSON report:
  `gh run download "$run" -R Dunqing/monitor-native-dom -p 'results-*'`. Test output and stack
  traces stay out of both; dispatch with `-f upload-logs=true` for a `logs-<kind>-<name>`
  artifact with the full logs.
- **Build comparison**: the run's summary gives each project's change in wall time and peak memory per
  pool, as faster, slower or within noise, and the `benchmark-experiment` artifact holds the same
  as JSON. A run dispatched from monitor `main` also appears on the
  [dashboard](https://monitor-native-dom.void.app/) under Build comparisons, with the branch name and
  both commits, which are public.
- A failure that also fails on `main` isn't yours: compare with the latest daily run or the
  [known failures](benchmarks/realworld-known-failures). A new failure is either a native-dom bug
  or native-dom matching Chromium where the test expects jsdom; record which (see
  [Known failures](#known-failures)).

**Still run locally** when you iterate on one failing test (`pnpm compatibility
--native-dom=/path/to/native-dom --no-build --suites=<one>`, see [Running it locally](#running-it-locally)),
need a debugger or a profile, or change this harness itself. Use Actions for the before-push
check and for any number you report: give the run link with the commit it measured.

**WPT** runs in native-dom's repository, not here. `gh workflow run wpt.yml -R Dunqing/native-dom --ref <branch>` runs the whole
selection as parallel shards and checks the merged run against `tests/compat/wpt`'s
classifications; add `-f folders=dom/nodes,dom/events` to run some folders. See native-dom's
`tests/compat/wpt/README.md`.

## Benchmarking in Actions

[Benchmark](.github/workflows/benchmark.yml) measures wall time, peak memory, and DOM CPU plus
setup on **Node 26**. The full matrix is scheduled daily at **04:00 Singapore time** (20:00 UTC the
previous day) against native-dom `main`. GitHub queues scheduled runs, often for hours: in December
2026 most started three to six hours late. A scheduled run measures nothing when it would only repeat
the last full run: the same native-dom commit and Node release, every project succeeded, and no change
here to a file that affects measurements (`src/benchmark-unchanged.ts`). Its summary says why it ran
or skipped; a dispatched run or a re-run always measures. The dashboard shows when its results last changed, in the
reader's time zone.

```sh
gh workflow run benchmark.yml -R Dunqing/monitor-native-dom --ref main \
  -f ref=main -f suites='suite:tanstack-react-query,browser:preact'
```

`--ref` selects the monitor workflow branch; `-f ref=` selects the native-dom revision. Omit
`suites` for the full matrix. Use `suite:` or `browser:` to disambiguate names such as `vueuse`.

Reka UI, Directus, Element Web, and Mattermost still measure wall time and peak memory
by default, but skip the separate CPU profiling passes. To collect CPU profiles, dispatch a run
with `-f profile-large=true` and select the suites you need.

The largest suites run whole, split into parts: n8n in 12, Directus, Element Web and Mattermost
in 2 (`shards` in `benchmarks/benchmark-plan.json`). Each part is a job that measures
its share of the test files on every side, so each comparison stays on one machine; a merge job
then combines the parts, summing wall times and test counts and keeping the largest part's peak
memory, and publishes the project as one row. Directus, Element Web and Mattermost run three rounds
and a warmup; n8n runs three without one, as its first round is no slower than the rest. Parts can
land on runners with different CPUs: the merge then records each part's machine, and the project compares with other runs as one on a
different machine. Split suites skip the CPU profiling passes, and paired runs don't take them.

Each job records its machine (CPU model, core count, memory and runner image) in its plan, prints
it in the job log and shows it in the project's details on the dashboard. GitHub's runners don't
all have the same CPU, and a faster CPU shrinks every DOM's time but not the fixed setup they
share, which moves ratios by a few percent: check the machine before reading a small change between
runs as a native-dom change.

For native-dom `main` runs from monitor `main`, each project publishes to the dashboard when its
job finishes. The page opens with the newest finished full run and links to the one in progress; it
refreshes about once a minute during an active run, and earlier runs remain selectable. The final Actions summary archives the matrix. Runs against another branch, tag, or
explicit SHA are available in Actions but do not update the dashboard. Raw reports are Actions
artifacts; set `upload-logs`
for detailed benchmark logs, which can contain test output and stack traces. Benchmark jobs set
`BENCHMARK_REDACT_OUTPUT=1`, so failing runs print their failing test names but not their output,
and the report artifacts carry no output either.

### Reading the results

| Comparison                                | What runs                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| Same test pool                            | native-dom, happy-dom and/or jsdom on the project's own pool and settings: the DOM comparison |
| native-dom's default pool                 | native-dom on `realmPool`, its default pool, versus the reference on the project's pool       |
| `realmPool` vs isolation off (diagnostic) | native-dom on `realmPool` versus happy-dom and jsdom with isolation off; opt-in projects only |
| Isolation off (diagnostic)                | Every DOM on the project's pool with isolation off, like for like; opt-in projects only       |
| Browser mode                              | native-dom on `threads` or `realmPool` versus Playwright Chromium                             |
| Matched `vmForks`                         | Available DOMs all use `vmForks`; opt in with `vm-forks` for selected Vitest suites           |

The dashboard leads with the same test pool, the project's own, the comparison every project has and the only one that
compares DOMs alone: the at-a-glance tiles, the tables and the day-to-day trends follow it. Each
tile gives the typical (median) wall-time ratio against one reference, a bar of how many projects
native-dom wins, ties and loses, and memory and DOM + setup below. native-dom's default pool, `realmPool`,
follows for every Vitest project: what switching to native-dom gets you, including
`realmPool`'s own speedup. The isolation-off comparisons are folded away under Diagnostics, and the
tables show them when "Isolation off" is ticked (`?diagnostics=1` keeps it in a link).
`realmPool` vs isolation off is shaded neutral in the tables: it measures what `realmPool`'s
per-file isolation still costs, not a loss to another DOM. Isolation off compares native-dom with
isolation off too, like for like, for suites that can run without it. A switch above the tables
picks the metric they show: wall time, peak memory or DOM + setup (`?metric=memory` or `?metric=dom-setup` keeps it in a link). An opened project lists every
metric; a project with nothing comparable gets one line with the reason.

The harness adapts the upstream commands and applies the same exclusions to each side. The
[benchmark-only test list](benchmarks/benchmark-skip-tests.json) omits tests that assert jsdom or
happy-dom serialization (Lexical) or use `<select>` iteration that happy-dom lacks (Svelte).
The isolation-off baseline is opt-in. Most projects' tests share state between files, so happy-dom
and jsdom fail them with isolation off, from a few flaky tests to over a thousand, while
`realmPool` gives each file a fresh realm. Only TanStack Solid Query, TanStack React Query, React
Hook Form, Radix UI, Mantine, Lexical and Mattermost run it, because happy-dom and jsdom pass
them with isolation off without skipping any test. The others show `realmPool` end to end only.
native-dom runs with isolation off on the same projects; its failures there only mark its rows not
comparable.
VueUse's timed browser comparison omits its IndexedDB and WebSocket fake-timer files. These
benchmark-only exclusions do not apply to standalone compatibility runs. Every browser mode of
bits-ui, compatibility runs included, skips two pin-input tests that are flaky on native-dom
(bits-ui's selection-sync timers race `selectionchange`). Every browser mode of Vuetify skips four
VAudio and VVideo tests that need the Web Audio API, which native-dom doesn't implement, and 30
tests that fail on Chromium too, because Vitest 5's `toHaveTextContent` matches the whole text.
It also skips two timing-flaky VInfiniteCarousel tests, so a timed-out round can't skew its
timing: one flaky on native-dom, whose animation frames run closer together than Chromium's, one
flaky on Chromium. Browser projects' known failures can also run in place, accepted only in the
modes they list, like Node suites' (`runInPlace` with `modes`).
In CI each run has a time limit: three times the same side's first run, at least 10 minutes,
and never past a deadline 15 minutes before the job's own limit. After every round the job also
projects the rounds left and the profiled runs; if they can't finish by the deadline, it stops
there and says so. A hung run or a runner far slower than usual then fails in minutes, not at
the job's limit hours later; re-run the job, or give the suite more parts.
Known failures marked `runInPlace` still execute. Their failures are accepted: a run that fails
only in tests listed for its DOM still counts, as long as both sides ran the same tests.

- **Wall time** is the median of the timed rounds. The dashboard shows one row per project, with
  one cell per reference: its value ÷ native-dom's, so ▲ 1.23× means native-dom is 1.23× faster and
  ▼ that it is slower. Click a column header to sort by it, and again to turn the order round. A
  ratio inside the job's A/A noise, "noise" on the page, is even; without an A/A estimate, differences
  under 5%, and wall times whose fastest and slowest rounds overlap, count as even. See the
  [round plan](benchmarks/benchmark-plan.json); a single round does not establish repeatability.
- **Peak memory** is the median peak PSS of the process tree on Linux. `realmPool` can run faster
  and use more peak memory. The A/A control compares two installs of the same build, not two
  native-dom revisions; the project pool and `realmPool` each have their own (`aa` and `realm-aa`).
- **DOM CPU + setup** is not total runner CPU. Profiles are collected after timing; an invalid
  profile suppresses the CPU comparison, not an otherwise valid wall-time comparison.

`realmPool` turns Vitest's isolation off and reuses workers, so native-dom's default-pool rows include the
pool's own speedup. The matched rows run every DOM with `--no-isolate` on the same job
(`isolateOffBaseline` in the round plan) and check from the reporter that every side's DOM files
ran without isolation. They are closer, not identical: realmPool still starts each file in a fresh
realm.

A run with a few failures still counts: up to 3, or 0.1% of its tests, whichever is more, failing
tests and unhandled errors together, each repeat of an unhandled error counted, provided every
test ran, no test file failed to load, none timed out and the report says whether it had
unhandled errors. A suite split into parts is allowed the sum of its parts' allowances, and a
profiled run is held to the same limit. A flaky test
then neither stops the benchmark nor fails the job, and its run keeps its time, since the workload
fingerprint counts a failed test as one that ran. Its failures are recorded by name in the
summary's "Failures recorded" table and the feed's per-project `failures`, which the dashboard
lists below the tiles, to look into later; correctness is the Compatibility workflow's job, which
fails on any unexpected failure (`src/benchmark-failures.ts`). The rest of this paragraph is about
failures beyond that. Any failing side fails the Actions job, except the optional vm pools and native-dom with isolation
off, whose failures only mark their rows not comparable. Those rows have no A/A control and stay
indicative. When native-dom fails, the job stops after that round, with no CPU
profiles: every side has run once more, so its log lists each side's failures, and the summary
marks the project's rounds incomplete. In browser mode, a test Chromium also failed in the same
round doesn't count, so flaky tests and Chromium's own failures don't stop the job. A reference DOM's failure doesn't stop the job: it marks
only that reference's rows, and the rest still publish.

Every side skips the same tests, so a row covers only part of a suite. The summary's "Left out on
every side" table and the feed's `excluded` counts split them into tests native-dom fails, tests a
reference fails, the benchmark-only skip list, excluded files, and failures that run in place. The
dashboard gives the total of the tests native-dom fails above its tiles, counting each project once,
and marks the projects where they are 5% or more of the suite.

The job's A/A spread (largest |log ratio| between two installs of one build in any round) is the
noise band for the rows of that pool: `aa` for the project pool, `realm-aa` for `realmPool`. A ratio inside it is a tie (`tie` in the feed, "within A/A
noise" in the summary). Rows with one round or no A/A estimate are `indicative`. The feed records
happy-dom's, jsdom's and Chromium's versions (`other.domVersion`); a version that changes between
rounds invalidates the row.

Ratios require passing, complete, equivalent workloads. Vitest checks which tests ran, by name, and
no unlisted test may fail (the reporter also fingerprints each test file, so the summary names the
files behind "tests changed" and "different tests"); Jest checks counts. Only timed rounds are
compared this way, not the warmup. A failed reference does not invalidate a valid comparison against
another. The dashboard flags a pair that is not comparable, with the reason, and leaves it out of
the headline counts and medians, which use only comparable pairs.

**Day to day.** Each run lands on a different GitHub runner, so the dashboard tracks native-dom's
ratio against the references that ran beside it rather than raw seconds. Each table's trend column
draws that ratio, for the metric shown, over the last 14 full runs. The line passes over runs with
no comparable result, and over changes of setup or reference version; a dot is hollow where the
ratio also moved by at least 10% and more than either run's A/A noise. Up is better for native-dom,
and the dashed line is each line's usual level, not 1×. Hover a run for its ratios, or focus the
chart and use the arrow keys; the tooltip names every such change. Click the run (or press Enter) to
open its native-dom commits on GitHub, compared with the last run before it that had a result.
**Since the previous run** lists projects whose ratio moved, against every comparable reference in
the same direction, by more than either run's A/A noise and at least 5%. GitHub often assigns
another CPU, so wall-time ratios also compare across machines, where the least is 10%; memory ratios
compare only on the same kind of machine. These are leads, not verdicts: confirm a library suite
with the paired run its row offers, which compares the two native-dom builds on one runner.

**Slow drift** lists projects whose wall-time ratio moved one way over the recent full runs, in
small steps the comparison above misses or in one that lasted: against every reference, the last
three runs' median is at least 5% from the first three's, and the runs between tend the same way
(Mann-Kendall z of 2 or more). It needs six runs since the project's setup last changed.

### Alerts and history

After each full run, the [Benchmark workflow](.github/workflows/benchmark.yml) keeps one GitHub
issue up to date (`scripts/benchmark-alert.mjs`). It opens when a project's wall time:

- fell below its level, the median of its last three comparable results (at least two), by more than the
  threshold above twice in a row, or once by at least twice the threshold;
- drifted slower;
- had no usable result twice in a row, or a run measured nothing at all.

Browser projects vary more, so they need a loss of at least 10%. Each entry links to the project and the native-dom commits, with the command that confirms it on one
machine, where a paired run can measure it. A new entry on an open issue also gets a comment. An
entry ends once half of the loss is back for two runs in a row, or when a setup change means that
nothing compares any more, which a comment says. The issue closes when none are left. Close it
yourself to accept the current results: what it listed won't be raised again.

The feed keeps the latest 14 full runs. `history.jsonl`, also on `benchmark-data`, keeps a smaller
record of every finished full run, one per line, since 14 December 2026
(`scripts/benchmark-history.mjs`). Some early runs are missing, and those before run #32 can't be
compared across machines. To see what the alert would do now, without changing anything:

```sh
git fetch origin benchmark-data && git show FETCH_HEAD:history.jsonl > /tmp/history.jsonl
node scripts/benchmark-alert.mjs /tmp/history.jsonl --dry-run
```

### CPU breakdown and flamegraphs

Open a project on the dashboard to see **Where CPU time goes**: one stacked bar per DOM showing how
much of the test workers' CPU time ran the DOM, the test runner, the tests and app, other
dependencies, Node and GC. The measure job counts it from the saved profiles with
`src/benchmark-cpu-breakdown.ts`; the publish job rebuilds the file from the expected shape (a
few numbers per DOM) and stores it on `benchmark-data` as `cpu-breakdown/<run id>/<entry>.json`,
pruned with the run. As in own cost, native code (native-dom's Rust), V8 builtins and Node's own
modules count toward the file that called them, and "node" is what no file called; a library a
DOM calls directly (jsdom's parse5, cssstyle and so on) counts as that DOM. The profiler slows code down, so compare shares, not totals with the timed results.

The raw profiles are not uploaded by default. For a flamegraph, dispatch a run with
`-f upload-profiles=true`: each project then gets a 7-day `profiles-<project>` download, linked
from its details as **CPU profiles ↓**. Drop a `.cpuprofile` from
`profiles/<side>/<suite>-<dom>/` on [speedscope](https://www.speedscope.app) or load it in Chrome
DevTools' Performance panel. The repository is public, so anyone signed in to GitHub can download
them, and they name native-dom's JS functions and source files (not its source, and no test
output). Profiles, and so the CPU breakdown, exist only where the round plan profiles DOM + setup:
the large suites also need `profile-large`, and browser projects have none.

### Build comparisons: a branch against main

Pass `baseline` to compare two native-dom revisions on the same runner, such as an optimization
branch against main. In paired mode, `suites=all` selects TanStack React Query and Lexical. Browser
mode and `vm-forks` are not supported here.

```sh
gh workflow run benchmark.yml -R Dunqing/monitor-native-dom --ref main \
  -f ref=<branch> -f baseline=main -f suites=suite:vueuse,suite:tiptap
```

The runner rotates base, head, and a second head install (A/A) through one warmup and five timed
rounds, on the project pool and, for Vitest suites, on `realmPool`. Wall time and peak memory each
count as faster or slower only if every round moved the same way and the median change exceeds 10%
and the largest A/A swing; otherwise the change is within noise.

A paired run started from main publishes as a **build comparison**, in the dashboard's
[tab of that name](https://monitor-native-dom.void.app/#build-comparisons), with the branch, both
commits and each project's result per pool. Build comparisons are kept apart from the daily runs (the feed's `experiments` list, newest 10) and never count toward the
at-a-glance tiles or trends. Branch names and commits are public on the page.

## Compatibility in Actions

[Compatibility](.github/workflows/compatibility.yml) runs selected entries once on native-dom
on **Node 24**. The summary reports test results and wall time; it does not enforce timing budgets.
It covers every suite and browser project, Benchmark the same set except the suites that
`notBenchmarked` in `benchmarks/benchmark-plan.json` lists, with why (Trilium's client and CKEditor
plugins, for now).

```sh
gh workflow run compatibility.yml -R Dunqing/monitor-native-dom --ref main \
  -f ref=main -f suites='suite:tanstack-react-query,browser:preact'
```

It also runs every entry on native-dom `main` every 6 hours (00:17, 06:17, 12:17 and 18:17 UTC),
skipping a commit that already has a full run. native-dom's `monitor-compatibility.yml` can send
a `native-dom-push` repository dispatch with `{"sha":"<commit>"}`, which runs every entry on
that commit; each dispatched commit has its own concurrency group. As in Benchmark, failing runs
print their failing test names but not their output, and the result artifacts carry none; set
`upload-logs` for the full run logs, which can contain test output and stack traces. Both
workflows use a read-only `NATIVE_DOM_TOKEN` to access the native-dom repository.
Measurement jobs cannot write to the monitor repo; separate publishing jobs update the public
data feed. Void deploys the site on monitor `main` pushes, not on data updates.

## Running it locally

Use Node 26 to match Benchmark or Node 24 to match Compatibility in Actions. Install pnpm 10,
Corepack, Git, and a Rust toolchain that can build the selected native-dom revision.

```sh
pnpm install --frozen-lockfile
pnpm compatibility --ref=main --suites=suite:tanstack-react-query,browser:preact
pnpm compatibility --native-dom=/path/to/native-dom --no-build
pnpm check
```

`--native-dom` uses a local checkout; `--no-build` requires an existing build. Use `--resume` to
keep finished entries. Checkouts and installs go under `NATIVE_DOM_REALWORLD_ROOT` (default
`/tmp/native-dom-realworld`). Compatibility reports go to `tmp/monitor/<commit>/` by default.
See [the harness guide](docs/harness.md) for local benchmarks, Playwright setup, logs, and budgets.

## Maintainer reference

- [Suite pins](benchmarks/realworld-repos.json), [setup scripts](benchmarks/realworld-setup), and
  [known failures](benchmarks/realworld-known-failures)
- [Suite definitions](src/realworld-suites.ts), [browser projects](src/browser-mode.ts), and
  [benchmark plan](benchmarks/benchmark-plan.json)
- [Dashboard source](dashboard) and [public results feed](https://github.com/Dunqing/monitor-native-dom/blob/benchmark-data/results.json)

The harness lives only here: native-dom no longer keeps a copy, so change it in this repository.

### Known failures

A new project starts with its known failures: run it on every DOM, and give each failing test an
entry in `benchmarks/realworld-known-failures/<suite>.json`, in a group whose reason says why it
fails. Check the cause before listing a test:

- **native-dom matches Chromium**, and the test expects jsdom's or happy-dom's behavior: say so in
  the reason ("Chromium-correct", "jsdom-calibrated"), with what Chromium returned.
- **A reference DOM fails**: scope the group with `"doms"` and name the version, as in "fails on
  happy-dom 20.9.0".
- **native-dom fails and Chromium passes**: a native-dom bug. Report it to native-dom; list it only
  so the comparison can run.
- **A test fails in some rounds only**: name the runs it failed in.

Skipped tests never run, so nothing notices when an entry goes stale. Recheck the entries when what
they depend on changes:

- **A pin bump** in `benchmarks/realworld-repos.json`: rerun the project and update its entries.
- **A happy-dom or jsdom upgrade**: recheck the groups that name the old version.
- **A native-dom fix**: remove the entries the fix makes pass, with the fix.

See [Known failures](docs/harness.md#known-failures) in the harness guide for the file format.
