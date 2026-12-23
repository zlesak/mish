#!/usr/bin/env bash
# Deploys one release (app image + frontend release of the same version) to the release stack (W11). The same
# procedure runs on the VM (M4) and on the local staging-like stack. Runbook: docs/runbooks/deploy.md.
#
#   infra/deploy/deploy.sh <version>              e.g. 2026.11.28-2bd33ca
#   infra/deploy/deploy.sh <version> --rollback   used by rollback.sh (frontend first, then app)
#   infra/deploy/deploy.sh <version> --finish     used by rollback.sh: bring the app to the frontend's release
#   SEED=1 infra/deploy/deploy.sh <version>       then seeds the stack (scripts/seed, staging-like only; needs Node 24)
#
# Deploy order: install the frontend release (not served yet) → start the new app and wait until it is ready (its
# index migrations run before it listens) → record it → switch the frontend symlink in one rename → verify. The old
# frontend keeps working against the new API while the app restarts; the new frontend appears only once its API
# answers. If the new app does not become ready, or the script is interrupted (INT, TERM, or HUP = the SSH session or
# terminal went away) while it starts, the previous app image is started again and the result of that is reported as
# it is; the frontend is never switched. Every step also goes to $STATE_DIR/deploy.log, so a run whose terminal is
# gone can still be read. On the VM run it inside tmux/screen anyway (runbook). One run at a time: lock.sh.
# Rollback reverses the order: the previous frontend first (it works against the newer API), then the previous app.
#
# Exit codes: 0 live; 1 failed, previous app ready again; 2 usage; 3 failed AND the previous app is not ready (API
# down: docs/runbooks/deploy.md, "Přerušené nebo nepovedené nasazení"); 4 live, but the seed asked for with SEED=1
# failed (M2-14); 130 interrupted.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA="$(cd "$HERE/.." && pwd)"
STATE_DIR="${STATE_DIR:-$INFRA/.deploy}"
case "$STATE_DIR" in /*) ;; *) STATE_DIR="$INFRA/../$STATE_DIR" ;; esac
ENV_FILE="${ENV_FILE:-$INFRA/staging.env}"
export STATE_DIR ENV_FILE
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (cp infra/staging.env.example infra/staging.env)" >&2; exit 2; }
MISH_REGISTRY="${MISH_REGISTRY:-$(sed -n 's/^MISH_REGISTRY=//p' "$ENV_FILE" | tail -1)}"
export MISH_REGISTRY

VERSION="${1:-}"
MODE="${2:-deploy}"
usage() { echo "usage: deploy.sh <version> [--rollback|--finish]" >&2; exit 2; }
[[ "$VERSION" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || usage
case "$MODE" in deploy | --rollback | --finish) ;; *) usage ;; esac
WAIT_TIMEOUT="${WAIT_TIMEOUT:-240}"

LOG="$STATE_DIR/deploy.log"
mkdir -p "$STATE_DIR"
# Never fails: after a SIGHUP the terminal is gone and writing to it errors, which must not abort the restore.
step() {
  local line
  line="[$(date -u +%H:%M:%S)] $*"
  printf '%s\n' "$line" >>"$LOG" 2>/dev/null || true
  [ -n "${LOG_ONLY:-}" ] || printf '%s\n' "$line" 2>/dev/null || true
}
dc() { MISH_VERSION="$VERSION" "$HERE/compose.sh" "$@"; }
dc_at() { local v="$1"; shift; MISH_VERSION="$v" "$HERE/compose.sh" "$@"; }

# shellcheck source=lock.sh
. "$HERE/lock.sh"
take_deploy_lock "deploy.sh $VERSION $MODE"
DEPLOYED=""
[ -f "$STATE_DIR/release.env" ] && DEPLOYED="$(sed -n 's/^MISH_VERSION=//p' "$STATE_DIR/release.env")"

record() { # the app version compose.sh starts from now on; written atomically
  printf 'MISH_VERSION=%s\n' "$1" >"$STATE_DIR/release.env.tmp"
  mv -f "$STATE_DIR/release.env.tmp" "$STATE_DIR/release.env"
}

# Waits until the app container of <version> is healthy (= ready: migrations done, Mongo and Keycloak reachable),
# reading the container's own state. The exit code of `compose up --wait` is not relied on: in one round-2 run it
# exited 0 while the app was still "health: starting" and the frontend got switched; the reviewer's isolated run
# exited 1. Either way only a healthy container of the expected image counts.
# Fails fast on a crash loop (3 restarts), an exited or unhealthy container, and after WAIT_TIMEOUT seconds.
wait_app() {
  local v="$1" deadline=$((SECONDS + WAIT_TIMEOUT)) cid state
  while :; do
    cid="$(dc_at "$v" ps -a -q app)"
    state="$(docker inspect -f '{{.Config.Image}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} {{.RestartCount}}' "$cid" 2>/dev/null || true)"
    read -r image status health restarts <<<"$state"
    if [ "$image" = "${MISH_REGISTRY:-}mish-app:$v" ]; then
      if [ "$status" = running ] && [ "$health" = healthy ]; then return 0; fi
      if [ "$health" = unhealthy ] || [ "$status" = exited ] || [ "$status" = dead ] || [ "${restarts:-0}" -ge 3 ]; then
        step "app $v: $status ${health:-} (restarts ${restarts:-0})"
        return 1
      fi
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      step "app $v not ready after ${WAIT_TIMEOUT} s: ${state:-no container}"
      return 1
    fi
    sleep 2
  done
}

# Starts the previous app again and says honestly whether it is ready. Returns 0 if it is.
restore_previous() {
  if [ -z "$DEPLOYED" ] || [ "$DEPLOYED" = "$VERSION" ]; then
    step "no previous app to restore (deployed before: ${DEPLOYED:-none})"
    return 1
  fi
  step "starting the previous app $DEPLOYED again"
  if ! dc_at "$DEPLOYED" up -d app; then
    # E.g. its image is gone: no point waiting WAIT_TIMEOUT for a container that was never created (DEVCR-V4 r2-n1).
    step "previous app $DEPLOYED is NOT ready: compose could not start it"
    return 1
  fi
  if wait_app "$DEPLOYED"; then
    record "$DEPLOYED"
    step "previous app $DEPLOYED is ready"
    return 0
  fi
  step "previous app $DEPLOYED is NOT ready; last log lines:"
  dc_at "$DEPLOYED" logs --tail 20 app || true
  return 1
}

PHASE=prepare
on_signal() {
  local signal="$1"
  # One group HUP was seen to run this handler twice (a second signal while compose was being stopped); the first
  # one restores, any later one only exits.
  if [ -n "${INTERRUPTED:-}" ]; then exit 130; fi
  INTERRUPTED="$signal"
  # A second signal must not cut the restore short; after HUP the terminal is gone, so the rest goes to the log.
  trap '' INT TERM HUP
  if [ "$signal" = HUP ]; then
    LOG_ONLY=1
    exec >>"$LOG" 2>&1
  fi
  step "interrupted ($signal) while: $PHASE"
  if [ "$PHASE" = starting-app ]; then
    local frontend="frontend unchanged"
    [ "$MODE" = deploy ] || frontend="frontend is $VERSION; run rollback.sh again to finish"
    if restore_previous; then step "INTERRUPTED: $frontend, previous app ready"; else
      step "INTERRUPTED: API DOWN; $frontend; recover with: infra/deploy/deploy.sh ${DEPLOYED:-<last good version>}"; fi
  else
    step "INTERRUPTED: see docs/runbooks/deploy.md, \"Přerušené nebo nepovedené nasazení\""
  fi
  exit 130
}
trap 'on_signal INT' INT
trap 'on_signal TERM' TERM
trap 'on_signal HUP' HUP

step "release $VERSION (${MODE#--}), deployed now: ${DEPLOYED:-none}"
for image in app web; do
  ref="${MISH_REGISTRY:-}mish-$image:$VERSION"
  docker image inspect "$ref" >/dev/null 2>&1 || {
    step "pulling $ref"
    docker pull -q "$ref" >/dev/null
  }
done

start_app() {
  local what
  what="$(tr '[:lower:]' '[:upper:]' <<<"$1")"
  PHASE=starting-app
  step "starting app $VERSION and waiting until ready (migrations run first)"
  # `up -d` waits for the app's dependencies (Mongo, Keycloak healthy) before it starts the app; wait_app decides.
  dc up -d || true
  if wait_app "$VERSION"; then
    # Recorded at once: from here on compose.sh (and an interrupted run's recovery) knows the running app.
    record "$VERSION"
    PHASE=app-started
    return 0
  fi
  PHASE=restoring
  step "app $VERSION did not become ready; last log lines:"
  dc logs --tail 30 app || true
  local frontend="frontend unchanged"
  [ "$1" = deploy ] || frontend="frontend is $VERSION; run rollback.sh again to finish"
  if restore_previous; then
    step "$what FAILED: $frontend, previous app $DEPLOYED ready"
    exit 1
  fi
  step "$what FAILED AND RESTORE FAILED: API DOWN; $frontend. See docs/runbooks/deploy.md"
  exit 3
}

PHASE=installing-frontend
step "installing frontend release $VERSION into the releases volume"
dc run --rm -T release install

case "$MODE" in
  --rollback)
    PHASE=switching-frontend
    step "switching frontend to $VERSION (rollback)"
    dc run --rm -T release switch "$VERSION" --rollback
    start_app rollback
    ;;
  --finish)
    step "finishing: frontend is already $VERSION, bringing the app to it"
    start_app finish
    ;;
  *)
    start_app deploy
    PHASE=switching-frontend
    step "switching frontend to $VERSION"
    dc run --rm -T release switch "$VERSION"
    ;;
esac
PHASE=verifying
"$HERE/verify.sh" "$VERSION"
step "release $VERSION is live${DEPLOY_STARTED:+ (took $(( $(date +%s) - DEPLOY_STARTED )) s)}"

# The gateway's certificate (public), for tools on this machine that verify the stack's self-signed one
# (NODE_EXTRA_CA_CERTS for scripts/seed and perf/upload-150mb.ts). The release is live whether this works or not.
CA_FILE="$STATE_DIR/ca.pem"
if dc exec -T nginx cat /etc/nginx/ssl/fullchain.pem </dev/null >"$CA_FILE.tmp" 2>/dev/null && [ -s "$CA_FILE.tmp" ]; then
  mv -f "$CA_FILE.tmp" "$CA_FILE"
else
  rm -f "$CA_FILE.tmp"
  step "could not write $CA_FILE (docs/runbooks/deploy.md, \"Seed data\")"
fi

# Seed data (D8, M2-14): only when asked (SEED=1) on a deploy, and only where the test realm is imported (the seed
# signs in through its mish-e2e client: staging-like and e2e stacks; a production realm has no such client). The
# release is already live and stays live; a failed seed is reported with its own exit code.
if [ "${SEED:-}" = 1 ] && [ "$MODE" = deploy ]; then
  PHASE=seeding
  base_url="$(sed -n 's/^EXTERNAL_BASE_URL=//p' "$ENV_FILE" | tail -1)"
  step "seeding $base_url (scripts/seed/seed.ts)"
  if ! NODE_EXTRA_CA_CERTS="$CA_FILE" node "$INFRA/../scripts/seed/seed.ts" --base-url "$base_url"; then
    step "seed FAILED; release $VERSION is live. Run it again: NODE_EXTRA_CA_CERTS='$CA_FILE' node scripts/seed/seed.ts --base-url $base_url"
    exit 4
  fi
  step "seed done"
fi
