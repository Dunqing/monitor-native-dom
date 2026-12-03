# A git-hosted install runs the package's prepare script, which builds lib/.
(cd "$DEPS/matrix-js-sdk" && CI=true corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm build)
sed -i "s#\"github:element-hq/element-call\#main&path:/eslint\"#\"file:$DEPS/element-call/eslint\"#" package.json
sed -i "s#\"github:matrix-org/matrix-js-sdk\#develop\"#\"file:$DEPS/matrix-js-sdk\"#" apps/web/package.json
# Test files pick happy-dom in a docblock, which overrides the harness's environment.
# Turn the docblock into a marker that vitest.native-dom.config.ts reads instead.
grep -rlZ --include='*.test.ts' --include='*.test.tsx' '^// @vitest-environment happy-dom$' apps/web/src |
  xargs -0 sed -i 's#^// @vitest-environment happy-dom$#// native-dom-realworld: dom#'
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
# The unit tests import the workspace packages from their built output.
corepack pnpm exec nx run element-web:test:unit:prepare --outputStyle=stream
