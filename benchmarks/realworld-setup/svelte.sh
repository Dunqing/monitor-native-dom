# Vitest 4.1 to 5.1.2 in the harness copy only.
sed -i -E 's#"(vitest|@vitest/coverage-v8)": "\^4\.1\.11"#"\1": "5.1.2"#' package.json packages/svelte/package.json
# Turn the jsdom docblocks into a marker that vitest.native-dom.config.ts reads instead,
# so those files run in the harness's environment and the others stay on node.
grep -rlZ --include='*.ts' '^// @vitest-environment jsdom$' packages/svelte/tests |
  xargs -0 sed -i 's#^// @vitest-environment jsdom$#// native-dom-realworld: dom#'
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
