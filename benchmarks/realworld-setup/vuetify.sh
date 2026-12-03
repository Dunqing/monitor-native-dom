# No Vuetify commit is on Vitest 5 yet (master, dev and next all pinned ^4.1.11 on
# 2026-12-01), so the harness copy moves the four catalog entries to 5.1.2 and drops
# Vuetify's @vitest/browser patch: its one hunk stops Vitest 4's orchestrator from
# scaling the tester iframe, and Vitest 5 no longer scales it.
sed -i -E "s#^(  (vitest|'@vitest/(browser-playwright|coverage-istanbul|ui)')): '\^4\.1\.11'#\1: '5.1.2'#" pnpm-workspace.yaml
sed -i -E "s#^  - vitest@4\.1\.11#  - vitest@5.1.2#" pnpm-workspace.yaml
sed -i "/^  '@vitest\/browser': patches\/@vitest__browser.patch$/d" pnpm-workspace.yaml
CI=true corepack pnpm install --no-frozen-lockfile
