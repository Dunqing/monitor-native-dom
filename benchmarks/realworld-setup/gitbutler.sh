# Vitest 3.2 to 5.1.2 in the harness copy only.
sed -i -E 's#^  "@vitest/(browser|ui)": 3\.2\.[0-9]+#  "@vitest/\1": 5.1.2#; s#^  vitest: 3\.2\.6#  vitest: 5.1.2#' pnpm-workspace.yaml
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
# The desktop app imports its workspace packages from their built output.
corepack pnpm --filter "@gitbutler/desktop^..." -r build
corepack pnpm --filter "@gitbutler/desktop^..." -r --if-present prepare
corepack pnpm --filter "@gitbutler/desktop^..." -r --if-present package
(cd apps/desktop && corepack pnpm exec svelte-kit sync)
