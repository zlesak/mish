#!/usr/bin/env bash
# docker compose for the release stack (W11): infra/compose.yaml + infra/compose.staging.yaml, the stack's env file
# and the env file of the deployed release (MISH_VERSION, written by deploy.sh). Every deploy script goes through
# this, and so should a person: `infra/deploy/compose.sh ps`, `… logs app`, `… exec mongo mongosh …`.
#
#   ENV_FILE   stack configuration (default infra/staging.env)
#   STATE_DIR  deploy state on this machine (default infra/.deploy; on the VM keep it next to the checkout); a
#              relative path is taken from the repository root (also in deploy.sh and rollback.sh)
# MISH_VERSION in the environment overrides the deployed one (deploy.sh does that while switching).
set -euo pipefail
INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$INFRA/staging.env}"
STATE_DIR="${STATE_DIR:-$INFRA/.deploy}"
case "$STATE_DIR" in /*) ;; *) STATE_DIR="$INFRA/../$STATE_DIR" ;; esac
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (cp infra/staging.env.example infra/staging.env)" >&2; exit 2; }
args=(-f "$INFRA/compose.yaml" -f "$INFRA/compose.staging.yaml" --env-file "$ENV_FILE")
[ -f "$STATE_DIR/release.env" ] && args+=(--env-file "$STATE_DIR/release.env")
exec docker compose "${args[@]}" "$@"
