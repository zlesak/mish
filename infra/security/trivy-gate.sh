#!/usr/bin/env bash
# Vulnerability gate (W15, #94; .github/workflows/security-scan.yml runs `deps` and the third-party images,
# .github/workflows/e2e.yml (job `scan`) our release images; it runs the same locally):
#
#   infra/security/trivy-gate.sh deps               # pnpm-lock.yaml, dev dependencies included (they run in the build)
#   infra/security/trivy-gate.sh image <ref>...     # container images (ours and the third-party ones of compose)
#
# Fails (exit code = number of failing targets) on any CRITICAL finding that .trivyignore.yaml does not accept. That
# file holds only justified, expiring entries; there is no other exception list, and unfixed findings are not
# skipped (an unfixed CRITICAL is still a CRITICAL: it needs a statement, not silence). HIGH and lower are printed,
# not gated.
#
# Uses a local `trivy` when there is one, otherwise the pinned image (CI). TRIVY_CACHE_DIR keeps the database
# between runs.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# By digest, not tag alone: it gets the Docker socket (root on the runner), so a re-pushed tag must not change it.
TRIVY_IMAGE="aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb"
cd "$ROOT" || exit 2

if command -v trivy >/dev/null && [ -z "${TRIVY_IN_DOCKER:-}" ]; then
  trivy=(trivy)
else
  cache="${TRIVY_CACHE_DIR:-$HOME/.cache/trivy}"
  mkdir -p "$cache"
  trivy=(docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$cache:/root/.cache/trivy"
    -v "$ROOT:/src:ro" -w /src "$TRIVY_IMAGE")
fi
gate=(--scanners vuln --severity CRITICAL --exit-code 1 --ignorefile .trivyignore.yaml --no-progress)
report=(--scanners vuln --severity "HIGH,CRITICAL" --exit-code 0 --ignorefile .trivyignore.yaml --no-progress --quiet)

FAILED=0
run() { # run <label> <trivy args…>
  local label="$1"; shift
  echo "== $label"
  "${trivy[@]}" "$@" "${report[@]}" --format table "$TARGET" || true
  if "${trivy[@]}" "$@" "${gate[@]}" --quiet --format json --output /dev/null "$TARGET"; then
    echo "  ok    $label: no CRITICAL outside .trivyignore.yaml"
  else
    echo "  FAIL  $label: CRITICAL finding(s), see the table above"
    FAILED=$((FAILED + 1))
  fi
}

case "${1:-}" in
  deps)
    # prototypes/ is reference code that is never built or shipped (CONTEXT: prototypes/mf), node_modules is the
    # installed copy of what the lockfile already lists. pnpm 12 writes pnpm-lock.yaml as two YAML documents; trivy
    # reads the main one (the workspace's packages) but not the first, which pins pnpm itself
    # (packageManagerDependencies). pnpm is the build tool and ships in no image; Renovate keeps it current.
    TARGET=. run "dependencies (pnpm-lock.yaml)" fs --include-dev-deps --skip-dirs '**/node_modules' --skip-dirs prototypes
    ;;
  image)
    shift
    [ $# -gt 0 ] || { echo "usage: trivy-gate.sh image <ref>..." >&2; exit 2; }
    for ref in "$@"; do TARGET="$ref" run "image $ref" image; done
    ;;
  *)
    echo "usage: trivy-gate.sh deps | image <ref>..." >&2
    exit 2
    ;;
esac
exit "$FAILED"
