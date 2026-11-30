#!/usr/bin/env bash
# SBOM of the release images (W15, #94): SPDX JSON per image, made with syft from the image as built (every OS
# package and every node module that ships, not the lockfile's wish list). release.yml attaches the files to the
# GitHub release; e2e.yml (job `scan`) keeps them as a workflow artifact.
#
#   infra/security/sbom.sh <output dir> <image ref>...      # writes <output dir>/<name>_<tag>.spdx.json
#
# Uses a local `syft` when there is one, otherwise the pinned image (CI).
set -euo pipefail
# By digest, not tag alone: it gets the Docker socket (root on the runner), so a re-pushed tag must not change it.
SYFT_IMAGE="anchore/syft:v1.57.2@sha256:e97e20b6e6d1699c60296b66ab337941724f9bd06ac279d893eda89601fc4b2a"
OUT="${1:?usage: sbom.sh <output dir> <image ref>...}"
shift
[ $# -gt 0 ] || { echo "usage: sbom.sh <output dir> <image ref>..." >&2; exit 2; }
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
for ref in "$@"; do
  file="$(tr '/:@' '___' <<<"$ref").spdx.json"
  if command -v syft >/dev/null && [ -z "${SYFT_IN_DOCKER:-}" ]; then
    syft scan "docker:$ref" --quiet -o "spdx-json=$OUT/$file"
  else
    docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$OUT:/out" "$SYFT_IMAGE" \
      scan "docker:$ref" --quiet -o "spdx-json=/out/$file"
  fi
  packages="$(jq '.packages | length' "$OUT/$file")"
  [ "$packages" -gt 0 ] || { echo "SBOM of $ref lists no packages" >&2; exit 1; }
  echo "$OUT/$file: $packages packages"
done
