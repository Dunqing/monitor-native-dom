CI=true corepack pnpm install --frozen-lockfile
# The tests import the built package, and SvelteKit generates the tsconfigs they extend.
corepack pnpm -F bits-ui build
(cd tests && corepack pnpm exec svelte-kit sync)
(cd docs && corepack pnpm exec svelte-kit sync)
