#!/usr/bin/env bash
# One-command rollback to the release deployed before the current one (W11). Frontend symlink first, then the
# previous app image; both are already on the machine (old releases stay in the volume, old images stay local).
# Index migrations are not reverted: they must stay compatible with the previous release (docs/runbooks/deploy.md).
#
# Idempotent against what is recorded (DEVCR-V4 m2): if the app (infra/.deploy/release.env) and the frontend
# (`current`) differ – a rollback or deploy was interrupted or failed after one half – it finishes at the frontend's
# release instead of going one more release back. Running it again after a completed rollback goes one more back.
# deploy.sh prints the time it took (DEPLOY_STARTED).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA="$(cd "$HERE/.." && pwd)"
STATE_DIR="${STATE_DIR:-$INFRA/.deploy}"
case "$STATE_DIR" in /*) ;; *) STATE_DIR="$INFRA/../$STATE_DIR" ;; esac
export STATE_DIR
# shellcheck source=lock.sh
. "$HERE/lock.sh"
# Taken before planning, kept by deploy.sh: rollback.sh execs it (same pid), so no other deploy can slip in between
# and an interrupted rollback leaves no orphaned deploy.sh behind (DEVCR-V4 r2-m2).
take_deploy_lock "rollback.sh"
export DEPLOY_STARTED="${DEPLOY_STARTED:-$(date +%s)}"
APP=""
[ -f "$STATE_DIR/release.env" ] && APP="$(sed -n 's/^MISH_VERSION=//p' "$STATE_DIR/release.env")"
PLAN="$("$HERE/compose.sh" run --rm -T release plan-rollback "$APP" | tr -d '\r')"
read -r action target <<<"$PLAN"
case "$action" in
  rollback) echo "rollback: $APP -> $target"; exec "$HERE/deploy.sh" "$target" --rollback ;;
  finish) echo "rollback: finishing an interrupted switch, app $APP -> $target (= frontend)"; exec "$HERE/deploy.sh" "$target" --finish ;;
  *) echo "rollback: unexpected plan: $PLAN" >&2; exit 1 ;;
esac
