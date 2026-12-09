# The repository runs Vitest 5.0.5 through vite-plus's `vp test`. The harness runs
# `vitest` itself, so the harness copy installs that version at the root, with
# jsdom for the jsdom runs.
node -e '
const fs = require("fs");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
Object.assign(pkg.devDependencies, { vitest: "5.0.5", jsdom: "27.4.0" });
fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");
'
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts
