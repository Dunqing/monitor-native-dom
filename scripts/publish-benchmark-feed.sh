#!/usr/bin/env bash
set -euo pipefail

# Only the generated result feed lives on this branch; Void tracks main, not this branch.
branch=benchmark-data
ref="refs/heads/$branch"
source=$1
# Optional: a project's flamegraph file and its path on the branch (flamegraphs/<run>/<entry>.json).
flamegraph=${3:-}
flamegraph_path=${4:-}
if [ -n "$flamegraph" ] && ! [[ "$flamegraph_path" =~ ^flamegraphs/[0-9]+/[A-Za-z0-9][A-Za-z0-9._-]*\.json$ ]]; then
  echo "Invalid flamegraph path: $flamegraph_path" >&2
  exit 1
fi
for attempt in {1..10}; do
  feed="$2-$attempt"
  if git ls-remote --exit-code --heads origin "$ref" >/dev/null; then
    git fetch --depth=1 --no-tags origin "$ref"
    git worktree add --detach "$feed" FETCH_HEAD
  else
    status=$?
    if [ "$status" -ne 2 ]; then exit "$status"; fi
    git worktree add --orphan -b "$branch-$attempt" "$feed"
  fi

  if [ -n "$flamegraph" ]; then
    mkdir -p "$feed/$(dirname "$flamegraph_path")"
    cp "$flamegraph" "$feed/$flamegraph_path"
  fi
  # Also prunes the flamegraphs of runs the feed no longer lists.
  node scripts/update-benchmark-feed.mjs "$feed/results.json" "$source"
  git -C "$feed" add -A results.json
  if [ -d "$feed/flamegraphs" ] || git -C "$feed" ls-files --error-unmatch flamegraphs >/dev/null 2>&1; then
    git -C "$feed" add -A flamegraphs
  fi
  if git -C "$feed" diff --cached --quiet; then exit 0; fi
  git -C "$feed" -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -m 'Publish benchmark results'
  if git -C "$feed" push origin "HEAD:$ref"; then exit 0; fi
  # Another benchmark may have published while we were preparing the feed. Never force-push.
  if [ "$attempt" -eq 10 ]; then exit 1; fi
  sleep "$((attempt + RANDOM % 5))"
done
