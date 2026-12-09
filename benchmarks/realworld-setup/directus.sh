# Vitest 4.1.12 to 5.1.2 in the harness copy only. engine-strict off: the repository
# asks for Node 26 and isolated-vm for Node 24; the app's tests run on Node 22.
sed -i -E "s#^(  ('@vitest/(coverage-v8|ui)'|vitest)): 4\.1\.12#\1: 5.1.2#" pnpm-workspace.yaml
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts --config.engine-strict=false
corepack pnpm --filter "@directus/app^..." -r build
