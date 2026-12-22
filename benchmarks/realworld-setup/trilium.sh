# The client's tests import the workspace packages from source, so the install is all they need.
CI=true corepack pnpm install --frozen-lockfile --ignore-scripts
