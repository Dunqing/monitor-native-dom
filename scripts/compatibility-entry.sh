#!/usr/bin/env bash
# Runs one suite or browser-mode project once on native-dom and writes its
# JSON report and a meta file for the summary (src/compatibility-summary.ts):
#
#   scripts/compatibility-entry.sh <suite|browser> <name> <results dir>
#
# Writes <dir>/<kind>-<name>.json and <dir>/<kind>-<name>.meta.json, and exits
# with the run's exit code. Used by `pnpm compatibility` and the Compatibility workflow.
set -euo pipefail

kind=$1
name=$2
results=$3
id="$kind-$name"
cd "$(dirname "$(realpath "$0")")/.."
mkdir -p "$results"

start=$(date +%s)
set +e
if [ "$kind" = suite ]; then
  pnpm -s bench:real:raw --suite="$name" --dom=native-dom --runs=1 --warmup=0 --json > "$results/$id.json"
else
  pnpm -s bench:browser --project="$name" --mode=native-dom --json > "$results/$id.json"
fi
code=$?
set -e
wall=$(($(date +%s) - start))
printf '{"id":"%s","kind":"%s","name":"%s","exitCode":%d,"wallSeconds":%d}\n' \
  "$id" "$kind" "$name" "$code" "$wall" > "$results/$id.meta.json"
exit "$code"
