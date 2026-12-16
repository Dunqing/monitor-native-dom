# ant-design commits no lockfile; --before resolves dependencies as of the pinned
# commit's date, so a later setup installs the same versions.
npm install --ignore-scripts --no-audit --no-fund --before=2026-12-16T04:00:00Z
# components/version/version.ts is generated (npm run version), and gitignored.
npx tsx scripts/generate-version.ts
