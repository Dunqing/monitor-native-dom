#!/usr/bin/env bash
set -euo pipefail

# Only the generated result feed lives on this branch; Void tracks main, not this branch.
branch=benchmark-data
ref="refs/heads/$branch"
source=$1
# Optional: a project's CPU breakdown file and its path on the branch (cpu-breakdown/<run>/<entry>.json).
breakdown=${3:-}
breakdown_path=${4:-}
if [ -n "$breakdown" ] && ! [[ "$breakdown_path" =~ ^cpu-breakdown/[0-9]+/[A-Za-z0-9][A-Za-z0-9._-]*\.json$ ]]; then
  echo "Invalid CPU breakdown path: $breakdown_path" >&2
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

  if [ -n "$breakdown" ]; then
    mkdir -p "$feed/$(dirname "$breakdown_path")"
    cp "$breakdown" "$feed/$breakdown_path"
  fi
  # Also adds finished full runs to history.jsonl, and prunes the CPU breakdowns of runs the feed
  # no longer lists.
  node scripts/update-benchmark-feed.mjs "$feed/results.json" "$source"
  git -C "$feed" add -A results.json
  if [ -f "$feed/history.jsonl" ]; then git -C "$feed" add history.jsonl; fi
  if [ -d "$feed/cpu-breakdown" ] || git -C "$feed" ls-files --error-unmatch cpu-breakdown >/dev/null 2>&1; then
    git -C "$feed" add -A cpu-breakdown
  fi
  if git -C "$feed" diff --cached --quiet; then exit 0; fi
  git -C "$feed" -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -m 'Publish benchmark results'
  if git -C "$feed" push origin "HEAD:$ref"; then exit 0; fi
  # Another benchmark may have published while we were preparing the feed. Never force-push.
  if [ "$attempt" -eq 10 ]; then exit 1; fi
  sleep "$((attempt + RANDOM % 5))"
done
