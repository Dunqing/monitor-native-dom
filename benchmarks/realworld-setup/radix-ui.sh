# Vitest 4.1 to 5.1.2 in the harness copy only.
sed -i -E 's#"vitest": "\^4\.1\.7"#"vitest": "5.1.2"#' package.json internal/test-utils/package.json
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
