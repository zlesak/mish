#!/bin/sh
# Runs the visual tests in the official Playwright image, the same one CI uses, so screenshots match pixel for pixel.
# Always linux/amd64 (what GitHub's ubuntu-latest runs): the arm64 variant of the same tag renders shadows and the
# dialog scrim differently, so baselines from an Apple-silicon host without --platform fail in CI (DEVCR-V2 W6-1).
# On arm64 hosts this runs under emulation (Colima/Docker Desktop with Rosetta or QEMU), ~1-2 minutes.
# Build Storybook first (pnpm --filter @mish/ui build-storybook). Pass Playwright arguments through, e.g.
#   pnpm --filter @mish/ui test-visual:docker --update-snapshots
# The repository is mounted at the same path, so the pnpm symlinks resolve; only pure-JS packages run inside
# (@playwright/test and the static server), no native binaries from the host's node_modules.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)
version=$(node -p "require('$here/node_modules/@playwright/test/package.json').version")
exec docker run --rm --init --ipc=host --platform linux/amd64 \
  -v "$repo:$repo" -w "$here" \
  -e CI= \
  "mcr.microsoft.com/playwright:v$version-noble" \
  node "$here/node_modules/@playwright/test/cli.js" test "$@"
