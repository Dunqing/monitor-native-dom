# The git-hosted wa-sqlite is installed from its clone in $DEPS.
sed -i "s#\"github:rhashimoto/wa-sqlite\#779219540f66cecaa159da32b3b8936697ba10a7\"#\"file:$DEPS/wa-sqlite\"#" \
  packages/frontend/editor-ui/package.json
# Only the editor and the workspace packages it imports; engine-strict off: the
# repository asks for Node 26, and the editor's tests run on Node 22.
CI=true corepack pnpm install --no-frozen-lockfile --ignore-scripts --config.engine-strict=false \
  --filter "n8n-editor-ui..."
corepack pnpm --filter "n8n-editor-ui^..." -r build
