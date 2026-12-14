#!/usr/bin/env bash
# Builds a native-dom checkout as the harness runs it and packs it:
#
#   scripts/build-native-dom.sh <native-dom checkout> <pack dir>
#
# The release binding (layout is always built in since native-dom 2bac56b),
# then the JavaScript packages. `pnpm -w build` would build native-core again,
# so native-core is left out of the package build. Used by `pnpm compatibility` and
# the Compatibility and Benchmark workflows.
set -euo pipefail

checkout=$(realpath "$1")
pack=$2
here=$(dirname "$(realpath "$0")")

(cd "$checkout" && pnpm install --frozen-lockfile)
(cd "$checkout/packages/native-core" && pnpm exec napi build --platform --release)
(cd "$checkout" && pnpm exec vp run --filter './packages/*' --filter '!@native-dom/native-core' build)
(cd "$here/.." && pnpm -s bench:real:install --native-dom="$checkout" --pack="$pack")
