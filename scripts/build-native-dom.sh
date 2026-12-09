#!/usr/bin/env bash
# Builds a native-dom checkout as the harness runs it and packs it:
#
#   scripts/build-native-dom.sh <native-dom checkout> <pack dir>
#
# The release binding with the layout feature (browser mode needs it, and the
# library suites run on it too), then the JavaScript packages. `pnpm -w build`
# would also build native-core again without layout, so native-core is left
# out of the package build. Used by `pnpm monitor` and the Run workflow.
set -euo pipefail

checkout=$(realpath "$1")
pack=$2
here=$(dirname "$(realpath "$0")")

(cd "$checkout" && pnpm install --frozen-lockfile)
(cd "$checkout/packages/native-core" && pnpm exec napi build --platform --release --features layout)
(cd "$checkout" && pnpm exec vp run --filter './packages/*' --filter '!@native-dom/native-core' build)
(cd "$here/.." && pnpm -s bench:real:install --native-dom="$checkout" --pack="$pack")
