#!/usr/bin/env bash
# Permission matrix vs. contracts (docs/security/README.md "Vazba na kontrakty", #17): every operation in docs/api
# names existing matrix actions (x-mish-permission) and back, and x-mish-roles equals the role gate the app computes
# from docs/security/permissions.yaml. The same code runs in @mish/service-kit at startup.
#
# Usage: scripts/security/check-matrix.sh [root]   root = a directory with docs/security/ and docs/api/ (default: repo)
# Needs the built kit: pnpm --filter @mish/service-kit build
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cli="$repo/packages/service-kit/dist/cli/check-matrix.js"
if [[ ! -f "$cli" ]]; then
  echo "check-matrix: $cli missing; run: pnpm --filter @mish/service-kit build" >&2
  exit 2
fi
exec node "$cli" "${1:-$repo}"
