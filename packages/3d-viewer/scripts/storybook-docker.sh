#!/bin/sh
# Runs the WebGL smoke check (scripts/webgl-smoke.mjs) in the official Playwright image on linux/amd64 – what GitHub's
# ubuntu-latest runs, where Chromium has no GPU and WebGL 2 goes through SwiftShader (software). Use it to check
# locally that the scene renders on the CI runner (PLAN-DETAIL risk "WebGL v CI"). The full test-storybook needs
# native binaries for Linux and runs in CI (.github/workflows/viewer-storybook.yml) after a Linux `pnpm install`.
# Build Storybook first (pnpm --filter @mish/3d-viewer build-storybook). On arm64 hosts this runs under emulation.
# The repository is mounted at the same path, so the pnpm symlinks resolve; only pure-JS packages run inside.
#   pnpm --filter @mish/3d-viewer test-storybook:docker [runs=5] [story=with-model | with-meshopt-model]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)
version=$(node -p "require('$here/node_modules/playwright/package.json').version")
exec docker run --rm --init --ipc=host --platform linux/amd64 \
  -v "$repo:$repo" -w "$here" \
  "mcr.microsoft.com/playwright:v$version-noble" \
  sh -c 'node scripts/serve.mjs 6009 & sleep 1; node scripts/webgl-smoke.mjs "${1:-5}" http://127.0.0.1:6009 "${2:-with-model}"' sh "$@"
