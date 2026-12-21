#!/usr/bin/env bash
# The app image ships only what the API runs (#505): no test files, tests/ folders, fixtures or test configs of
# apps/api or of the @mish/* workspace packages that `pnpm deploy` copies into it. Those packages list their runtime
# files in package.json `files` (dist only); apps/api is pruned in app.Dockerfile, since pnpm deploy copies the
# deployed project itself whole.
#
#   infra/docker/check-app-contents.sh mish-app:<version>
#
# Third-party packages under node_modules are not checked: their contents are their maintainers' choice.
set -euo pipefail

image="${1:?usage: $0 <image>}"

# Exit status of the scan inside the image: 0 = listing complete (matching paths, if any, on stdout), 2 = not the app
# image (nothing to scan), anything else = find or the container failed, so a partial listing cannot pass.
status=0
found="$(docker run --rm -i --entrypoint sh "$image" -s <<'SCAN'
set -eu
cd /app 2>/dev/null || { echo "no /app"; exit 2; }
# Without the API entry point or any workspace package the scan below would pass on nothing.
test -f dist/main.js || { echo "no /app/dist/main.js"; exit 2; }
set -- node_modules/.pnpm/@mish+*/node_modules/@mish/*
test -d "$1" || { echo "no @mish packages under /app/node_modules/.pnpm"; exit 2; }
# Each find runs on its own, not in a pipe, so set -e stops the scan when one fails.
listing="$(find . -path ./node_modules -prune -o -print)"
packages="$(find "$@" -mindepth 1)"
printf '%s\n%s\n' "$listing" "$packages" | grep -E \
  -e '(^|/)(tests?|__tests__|__fixtures__|__mocks__|fixtures|testing)(/|$)' \
  -e '\.(test|spec|test-d|bench|fixture|stories)\.[^/]+$' \
  -e '(^|/)(vitest|stryker|test-runner-jest)\.config\.[^/]+$' || true
SCAN
)" || status=$?

if [ "$status" = 2 ]; then
  echo "$image is not the app image, nothing to scan: $found"
  exit 1
elif [ "$status" != 0 ]; then
  echo "scanning $image failed (exit $status):"
  echo "$found"
  exit 1
elif [ -n "$found" ]; then
  echo "$image carries test files or test-only folders ($(wc -l <<<"$found" | tr -d ' ') paths):"
  echo "$found"
  exit 1
fi
echo "$image: no test files, tests/ folders, fixtures or test configs in /app or the @mish packages"
