# The lockfile is npm 11's; the repository pins Node 24.11.1. The postinstall applies
# patch-package patches and builds the platform packages the tests import.
cd webapp
npx -y npm@11.6.2 ci --engine-strict=false --ignore-scripts --no-audit --no-fund
npm run postinstall
