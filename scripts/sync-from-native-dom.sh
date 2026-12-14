#!/usr/bin/env bash
# Until the cut-over, harness changes can still land in native-dom. This
# replays native-dom's harness commits made since the last sync onto the
# current branch, with the path mapping of the seed, and records the new sync
# point in NATIVE_DOM_SYNC once all of them apply.
#
#   scripts/sync-from-native-dom.sh [<native-dom ref>]   (default: main)
#
# Needs git-filter-repo. Cherry-pick keeps each commit's author; set
# GIT_COMMITTER_NAME/GIT_COMMITTER_EMAIL for the committer. A conflict stops the
# script with the cherry-pick in progress: resolve it, `git cherry-pick
# --continue`, and run the script again: commits already replayed are skipped.
set -euo pipefail

ref=${1:-main}
repo=$(git rev-parse --show-toplevel)
synced=$(cat "$repo/NATIVE_DOM_SYNC")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git clone -q --single-branch --branch "$ref" https://github.com/Dunqing/native-dom "$work/native-dom" 2>/dev/null ||
  { git clone -q https://github.com/Dunqing/native-dom "$work/native-dom" && git -C "$work/native-dom" checkout -q "$ref"; }
head=$(git -C "$work/native-dom" rev-parse HEAD)
paths=(
  'packages/bench/src/realworld*.ts' 'packages/bench/src/realworld*.mjs' 'packages/bench/src/realworld*.cjs'
  packages/bench/src/browser-mode.ts packages/bench/src/happy-dom-vitest-environment.ts
  packages/bench/src/jsdom-vm-vitest-environment.ts packages/bench/src/vm-pool-globals.ts packages/bench/src/cli.ts
  'benchmarks/realworld-*' benchmarks/browser-mode-configs
  scripts/check-realworld-baseline.mjs packages/bench/README.md packages/bench/scripts/realworld-apps-install.sh
)
mapfile -t originals < <(git -C "$work/native-dom" rev-list --reverse "$synced..$head" -- "${paths[@]}")

(
  cd "$work/native-dom"
  git filter-repo --force --quiet \
    --path-glob 'packages/bench/src/realworld*.ts' --path-glob 'packages/bench/src/realworld*.mjs' \
    --path-glob 'packages/bench/src/realworld*.cjs' \
    --path packages/bench/src/browser-mode.ts --path packages/bench/src/happy-dom-vitest-environment.ts \
    --path packages/bench/src/jsdom-vm-vitest-environment.ts --path packages/bench/src/vm-pool-globals.ts \
    --path packages/bench/src/cli.ts \
    --path-glob 'benchmarks/realworld-*' --path benchmarks/browser-mode-configs \
    --path scripts/check-realworld-baseline.mjs --path packages/bench/README.md \
    --path packages/bench/scripts/realworld-apps-install.sh \
    --path-rename packages/bench/src/:src/ --path-rename packages/bench/README.md:docs/harness.md \
    --path-rename packages/bench/scripts/:scripts/
)
git -C "$repo" fetch -q "$work/native-dom" HEAD

for original in "${originals[@]}"; do
  filtered=$(awk -v old="$original" '$1 == old { print $2 }' "$work/native-dom/.git/filter-repo/commit-map")
  if [ -z "$filtered" ] || [ "$filtered" = 0000000000000000000000000000000000000000 ]; then
    continue
  fi
  echo "native-dom ${original:0:10} -> $(git -C "$repo" log -1 --format='%h %s' "$filtered")"
  if ! git -C "$repo" cherry-pick "$filtered"; then
    # Already applied (a commit replayed by an earlier, interrupted sync): skip it.
    if git -C "$repo" diff --quiet -- . ':!NATIVE_DOM_SYNC' && git -C "$repo" diff --cached --quiet; then
      git -C "$repo" cherry-pick --skip
    else
      exit 1
    fi
  fi
done
echo "$head" > "$repo/NATIVE_DOM_SYNC"
echo "synced to native-dom $head; commit NATIVE_DOM_SYNC"
