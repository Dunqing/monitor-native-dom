#!/usr/bin/env bash
# Clones and installs the real-world harness's application suites (tier "apps") at their
# pinned commits, under $NATIVE_DOM_REALWORLD_ROOT (default /tmp/native-dom-realworld).
#   realworld-apps-install.sh [gitbutler] [directus] [mattermost] [n8n] [element-web]
# With no arguments it installs all of them. Each app installs with its own lockfile and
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

# Git-hosted dependencies are cloned at the commit the app's lockfile pins and installed
# from that directory: their tarballs come from codeload.github.com, which the cloud
# container's proxy refuses for repositories not attached to the session.
dep() { # <dir> <url> <commit>
  mkdir -p "$root/deps"
  (cd "$root/deps" && clone "$@")
}

n8n() {
  clone n8n https://github.com/n8n-io/n8n 0aa1436b3d02999ca4ec7986222e7da58d6f98a7
  dep wa-sqlite https://github.com/rhashimoto/wa-sqlite 779219540f66cecaa159da32b3b8936697ba10a7
  cd n8n
  sed -i "s#\"github:rhashimoto/wa-sqlite\#779219540f66cecaa159da32b3b8936697ba10a7\"#\"file:$root/deps/wa-sqlite\"#" \
    packages/frontend/editor-ui/package.json
  # Only the editor and the workspace packages it imports; engine-strict off: the
  # repository asks for Node 26, and the editor's tests run on Node 22.
  CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts --config.engine-strict=false \
    --filter "n8n-editor-ui..."
  corepack pnpm --filter "n8n-editor-ui^..." -r build
  cd "$root"
}

element_web() {
  clone element-web https://github.com/element-hq/element-web 2673d3f7b512a01d280dd9cd8d5d74d21b818ff0
  dep matrix-js-sdk https://github.com/matrix-org/matrix-js-sdk 85fd814ed0fff730c0a621b8a5480fa4a55c48da
  dep element-call https://github.com/element-hq/element-call ab8340e3c2de7f823ceb8eadd5fab195c62d9095
  # A git-hosted install runs the package's prepare script, which builds lib/.
  (cd "$root/deps/matrix-js-sdk" && CI=true corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm build)
  cd element-web
  sed -i "s#\"github:element-hq/element-call\#main&path:/eslint\"#\"file:$root/deps/element-call/eslint\"#" package.json
  sed -i "s#\"github:matrix-org/matrix-js-sdk\#develop\"#\"file:$root/deps/matrix-js-sdk\"#" apps/web/package.json
  # Test files pick happy-dom in a docblock, which overrides the harness's environment.
  # Turn the docblock into a marker that vitest.native-dom.config.ts reads instead.
  grep -rlZ --include='*.test.ts' --include='*.test.tsx' '^// @vitest-environment happy-dom$' apps/web/src |
    xargs -0 sed -i 's#^// @vitest-environment happy-dom$#// native-dom-realworld: dom#'
  CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
  # The unit tests import the workspace packages from their built output.
  corepack pnpm exec nx run element-web:test:unit:prepare --outputStyle=stream
  cd "$root"
}

apps=("$@")
[ ${#apps[@]} -gt 0 ] || apps=(gitbutler directus mattermost n8n element-web)
for app in "${apps[@]}"; do
  case "$app" in
    gitbutler | directus | mattermost | n8n) "$app" ;;
    element-web) element_web ;;
    *) echo "unknown app: $app" >&2; exit 1 ;;
  esac
done
