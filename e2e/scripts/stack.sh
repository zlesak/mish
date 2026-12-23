#!/usr/bin/env bash
# The compose stack the e2e suite runs against (W14): the release stack of W11 (infra/compose.yaml +
# infra/compose.staging.yaml), deployed with the same infra/deploy/deploy.sh (and its verify.sh) as the staging-like
# stack, so CI tests exactly what a deploy produces. Used by .github/workflows/e2e.yml and locally (docs/runbooks/e2e.md).
#
#   e2e/scripts/stack.sh up <version>    images mish-app:<version> and mish-web:<version> must exist (build-images.sh,
#                                        or `docker load` in CI); validates the compose files, deploys, then copies the
#                                        release's files and build metadata out of the web image into release/<version>
#                                        (the suite reads its chunk maps: RELEASE_DIR=release/<version>). deploy.sh
#                                        leaves the gateway's certificate in $STATE_DIR/ca.pem (NODE_EXTRA_CA_CERTS
#                                        for scripts/seed and perf/upload-150mb.ts)
#   e2e/scripts/stack.sh logs            compose logs of every service (CI uploads them when a run fails)
#   e2e/scripts/stack.sh down            stops the stack and removes its volumes (always run it)
#
# Own compose project and state, so a run never touches the staging-like stack or another agent's stack:
#   COMPOSE_PROJECT_NAME  default mishv1-e2e
#   STATE_DIR             default e2e/.stack (deploy state, the env file); a relative path is taken from the repository
#                         root, as e2e/lib/stack-env.ts does for the suite. `down` deletes it, so it must be a directory
#                         e2e/.stack* of this checkout (e2e/.stack, e2e/.stack2, ...; not a symlink): anything else is
#                         refused with exit 2 before any command runs
#   ENV_FILE              default $STATE_DIR/stack.env, created from infra/staging.env.example (test values only); a
#                         relative path is taken from the repository root too
#   E2E_PORT              HTTPS port of a new env file: 9543 (default, as staging-like) or 9443 (as the dev stack) when
#                         that one is taken; the test realm's mish-spa client accepts redirects to these two only.
#                         The suite then needs BASE_URL=https://localhost:<port>.
# A second Docker slot next to the default one (9543, mishv1-e2e, e2e/.stack) differs in all three, for stack.sh and
# for the suite (which finds the stack's containers and env file from the same variables):
#   COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2 E2E_PORT=9443   (suite: BASE_URL=https://localhost:9443)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-mishv1-e2e}"
STATE_DIR="${STATE_DIR:-e2e/.stack}"
case "$STATE_DIR" in /*) ;; *) STATE_DIR="$ROOT/$STATE_DIR" ;; esac
STATE_DIR="${STATE_DIR%/}"
# `down` runs rm -rf on it: only a state directory e2e/.stack* of this checkout, one level, never a symlink.
state_ok=1
case "${STATE_DIR#"$ROOT"/e2e/}" in
  .stack | .stack[!./]*) case "${STATE_DIR#"$ROOT"/e2e/}" in */*) state_ok=0 ;; esac ;;
  *) state_ok=0 ;;
esac
if [ "$state_ok" != 1 ] || [ -L "$STATE_DIR" ]; then
  echo "STATE_DIR must be a directory e2e/.stack* of this checkout, not a symlink (got $STATE_DIR)" >&2
  exit 2
fi
export STATE_DIR
ENV_FILE="${ENV_FILE:-$STATE_DIR/stack.env}"
case "$ENV_FILE" in /*) ;; *) ENV_FILE="$ROOT/$ENV_FILE" ;; esac
export ENV_FILE
compose() { "$ROOT/infra/deploy/compose.sh" "$@"; }

case "${1:-}" in
  up)
    VERSION="${2:?usage: stack.sh up <version>}"
    mkdir -p "$STATE_DIR"
    if [ ! -f "$ENV_FILE" ]; then
      port="${E2E_PORT:-9543}"
      case "$port" in 9543) http=9180 ;; 9443) http=9080 ;; *) echo "E2E_PORT must be 9543 or 9443 (realm redirect URIs)" >&2; exit 2 ;; esac
      sed -e "s#^EXTERNAL_BASE_URL=.*#EXTERNAL_BASE_URL=https://localhost:$port#" -e "s#^HTTPS_PORT=.*#HTTPS_PORT=$port#" \
        -e "s#^HTTP_PORT=.*#HTTP_PORT=$http#" "$ROOT/infra/staging.env.example" >"$ENV_FILE"
      # e2e collects learning analytics, the browser collector (T2, AN-7) included (ADR 0008 R74); the template keeps
      # both off, since production starts from it too.
      echo 'FEATURE_FLAGS={"analytics.collect":true,"analytics.client":true}' >>"$ENV_FILE"
    fi
    # A random learner key per stack (the template has none, R73); also fills an env file made before AN-2.
    "$ROOT/infra/deploy/ensure-keys.sh" "$ENV_FILE"
    echo "== compose files valid ($COMPOSE_PROJECT_NAME)"
    MISH_VERSION="$VERSION" compose config -q
    echo "== deploy $VERSION"
    started=$SECONDS
    "$ROOT/infra/deploy/deploy.sh" "$VERSION"
    echo "== stack up and verified in $((SECONDS - started)) s"
    echo "== release files for the suite: release/$VERSION"
    rm -rf "$ROOT/release/$VERSION" "$ROOT/release/meta/$VERSION"
    mkdir -p "$ROOT/release/meta"
    cid="$(docker create "${MISH_REGISTRY:-}mish-web:$VERSION")"
    trap 'docker rm -f "$cid" >/dev/null' EXIT
    docker cp -q "$cid:/release/$VERSION" "$ROOT/release/$VERSION"
    docker cp -q "$cid:/release/meta/$VERSION" "$ROOT/release/meta/$VERSION"
    ;;
  logs)
    MISH_VERSION="${MISH_VERSION:-none}" compose logs --no-color --timestamps
    ;;
  down)
    # compose needs MISH_VERSION to read compose.staging.yaml even to stop; any value will do when no deploy happened.
    MISH_VERSION="${MISH_VERSION:-none}" compose down -v --remove-orphans
    rm -rf "$STATE_DIR"
    ;;
  *)
    echo "usage: stack.sh up <version> | logs | down" >&2
    exit 2
    ;;
esac
