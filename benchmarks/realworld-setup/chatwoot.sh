# Vitest 3.0.5 to 5.1.2, and Vite 6.4.2 to 7.3.3, which Vitest 5 needs, in the harness
# copy only (devDependencies and pnpm.overrides). engine-strict off: the repository asks
# for Node 24; its tests run on Node 22.
sed -i -E 's#"(vitest|@vitest/coverage-v8)": "3\.0\.5"#"\1": "5.1.2"#; s#"vite": "6\.4\.2"#"vite": "7.3.3"#' package.json
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts --config.engine-strict=false
