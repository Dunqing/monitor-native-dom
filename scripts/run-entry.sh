#!/usr/bin/env bash
# Runs one suite or browser-mode project once on native-dom and writes its
# JSON report and a meta file for the summary (src/ci-summary.ts):
#
#   scripts/run-entry.sh <suite|browser> <name> <results dir> [<shard i/n>]
#
# Writes <dir>/<kind>-<name>.json and <dir>/<kind>-<name>.meta.json (with
# -<i>of<n> before .json for a shard), and exits with the run's exit code. Used
# by `pnpm monitor` and the Run and Nightly workflows.
set -euo pipefail

kind=$1
name=$2
results=$3
shard=${4:-}
id="$kind-$name"
shard_args=()
if [ -n "$shard" ]; then
  id="$id-${shard%/*}of${shard#*/}"
  shard_args=(--shard="$shard")
fi
cd "$(dirname "$(realpath "$0")")/.."
mkdir -p "$results"

start=$(date +%s)
set +e
if [ "$kind" = suite ]; then
  pnpm -s bench:real:raw --suite="$name" --dom=native-dom --runs=1 --warmup=0 "${shard_args[@]}" --json > "$results/$id.json"
else
  pnpm -s bench:browser --project="$name" --mode=native-dom "${shard_args[@]}" --json > "$results/$id.json"
fi
code=$?
set -e
wall=$(($(date +%s) - start))
printf '{"id":"%s","kind":"%s","name":"%s","shard":"%s","exitCode":%d,"wallSeconds":%d}\n' \
  "$id" "$kind" "$name" "$shard" "$code" "$wall" > "$results/$id.meta.json"
exit "$code"
