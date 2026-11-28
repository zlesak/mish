#!/usr/bin/env bash
# Builds the two images of one release from the checked-out commit (W11): mish-app:<version> (apps/api) and
# mish-web:<version> (shell + remotes, MF-04). Prints the version as the last line.
#
#   infra/deploy/build-images.sh                 # version <YYYY.MM.DD>-<sha7>, as `pnpm build:release` names it
#   EXTRA_CA_FILE=/path/ca.pem infra/deploy/build-images.sh   # TLS-intercepting proxy (Zscaler): BuildKit secret,
#                                                # never part of a layer or of any committed file
#
# A tree with uncommitted changes is refused: the images report the commit as their version (GET /api/health,
# release.json), so they must be built from exactly that commit. Nothing is pushed (M1 has no registry; GHCR is M4).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
if [ -n "$(git status --porcelain)" ]; then
  echo "build-images: the working tree has uncommitted changes; commit them first (the image must be one commit)" >&2
  exit 1
fi
COMMIT="$(git rev-parse HEAD)"
VERSION="${RELEASE_VERSION:-$(date -u +%Y.%m.%d)-${COMMIT:0:7}}"
[[ "$VERSION" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || { echo "build-images: invalid version $VERSION" >&2; exit 1; }
secret=()
[ -n "${EXTRA_CA_FILE:-}" ] && secret=(--secret "id=extra_ca,src=$EXTRA_CA_FILE")
for image in app web; do
  echo "== ${MISH_REGISTRY:-}mish-$image:$VERSION ($COMMIT)" >&2
  docker build -f "infra/docker/$image.Dockerfile" "${secret[@]}" \
    --build-arg "RELEASE_COMMIT=$COMMIT" --build-arg "RELEASE_VERSION=$VERSION" \
    -t "${MISH_REGISTRY:-}mish-$image:$VERSION" . >&2
done
echo "$VERSION"
