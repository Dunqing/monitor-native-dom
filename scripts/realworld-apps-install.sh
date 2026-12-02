#!/usr/bin/env bash
# Clones and installs the real-world harness's application suites (tier "apps") at their
# pinned commits, under $NATIVE_DOM_REALWORLD_ROOT (default /tmp/native-dom-realworld).
#   realworld-apps-install.sh [gitbutler] [directus] [mattermost]
# With no arguments it installs all three. Each app installs with its own lockfile and
# --ignore-scripts; see "Applications" in packages/bench/README.md for why each step is there.
set -euo pipefail
root=${NATIVE_DOM_REALWORLD_ROOT:-/tmp/native-dom-realworld}
mkdir -p "$root"
cd "$root"

clone() { # <dir> <url> <commit>
  if [ ! -d "$1/.git" ]; then
    git init -q "$1"
    git -C "$1" remote add origin "$2"
  fi
  git -C "$1" fetch -q --depth 1 origin "$3"
  git -C "$1" checkout -q --force FETCH_HEAD
}

gitbutler() {
  clone gitbutler https://github.com/gitbutlerapp/gitbutler 996a89a604123e65a29de20a3ef3f22bf446a24b
  cd gitbutler
  # Vitest 3.2 to 5.1.2 in the harness copy only.
  sed -i -E 's#^  "@vitest/(browser|ui)": 3\.2\.[0-9]+#  "@vitest/\1": 5.1.2#; s#^  vitest: 3\.2\.6#  vitest: 5.1.2#' pnpm-workspace.yaml
  CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
  # The desktop app imports its workspace packages from their built output.
  corepack pnpm --filter "@gitbutler/desktop^..." -r build
  corepack pnpm --filter "@gitbutler/desktop^..." -r --if-present prepare
  corepack pnpm --filter "@gitbutler/desktop^..." -r --if-present package
  (cd apps/desktop && corepack pnpm exec svelte-kit sync)
  cd "$root"
}

directus() {
  clone directus https://github.com/directus/directus d1ce52c68d5d14a1c1ed3000f95e707231de89ab
  cd directus
  # Vitest 4.1.12 to 5.1.2 in the harness copy only. engine-strict off: the repository
  # asks for Node 26 and isolated-vm for Node 24; the app's tests run on Node 22.
  sed -i -E "s#^(  ('@vitest/(coverage-v8|ui)'|vitest)): 4\.1\.12#\1: 5.1.2#" pnpm-workspace.yaml
  CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts --config.engine-strict=false
  corepack pnpm --filter "@directus/app^..." -r build
  cd "$root"
}

mattermost() {
  clone mattermost https://github.com/mattermost/mattermost 6ef31b4bbb7d7d35fe368cd4066e1f5815bb1635
  # The lockfile is npm 11's; the repository pins Node 24.11.1. The postinstall applies
  # patch-package patches and builds the platform packages the tests import.
  (cd mattermost/webapp && npx -y npm@11.6.2 ci --engine-strict=false --ignore-scripts --no-audit --no-fund && npm run postinstall)
}

apps=("$@")
[ ${#apps[@]} -gt 0 ] || apps=(gitbutler directus mattermost)
for app in "${apps[@]}"; do
  case "$app" in
    gitbutler | directus | mattermost) "$app" ;;
    *) echo "unknown app: $app" >&2; exit 1 ;;
  esac
done
