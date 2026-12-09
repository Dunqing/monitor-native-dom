# Hoists Jest's packages in the harness copy: native-dom's and happy-dom's Jest
# environments take jest-environment-node and @jest/* as peers, which pnpm's
# isolated layout keeps out of the root node_modules.
printf "publicHoistPattern:\n  - '*jest*'\n" >> pnpm-workspace.yaml
CI=true corepack pnpm install --frozen-lockfile --ignore-scripts
