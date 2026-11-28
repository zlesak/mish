# One deploy or rollback at a time per stack (DEVCR-V4 r2-m2). Sourced by deploy.sh and rollback.sh.
#
#   take_deploy_lock "<what>"   take $STATE_DIR/deploy.lock or fail fast naming the holder; released on EXIT
#
# The lock is a directory (mkdir is atomic) with an `owner` file: "<pid> <started UTC> <what>". A lock whose pid no
# longer runs (SIGKILL, reboot) is stale and taken over with a message; one without an owner file too (the holder died
# between mkdir and writing it). rollback.sh takes the lock and then `exec`s deploy.sh: same pid, so deploy.sh keeps
# it. Manual release, only when the holder is certainly gone: rm -r infra/.deploy/deploy.lock
DEPLOY_LOCK="${STATE_DIR:?STATE_DIR is required}/deploy.lock"

release_deploy_lock() {
  local owner
  owner="$(cat "$DEPLOY_LOCK/owner" 2>/dev/null || true)"
  if [ "${owner%% *}" = "$$" ]; then rm -rf "$DEPLOY_LOCK"; fi
}

take_deploy_lock() {
  local what="$1" owner pid
  mkdir -p "$STATE_DIR"
  while ! mkdir "$DEPLOY_LOCK" 2>/dev/null; do
    owner="$(cat "$DEPLOY_LOCK/owner" 2>/dev/null || true)"
    pid="${owner%% *}"
    if [ "$pid" = "$$" ]; then # inherited through exec (rollback.sh → deploy.sh)
      trap release_deploy_lock EXIT
      return 0
    fi
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      echo "deploy lock: another deploy is running: pid $owner. Wait for it to finish; remove $DEPLOY_LOCK only if that process is gone." >&2
      return 1
    fi
    echo "deploy lock: removing stale deploy lock (${owner:-no owner}): its holder no longer runs" >&2
    rm -rf "$DEPLOY_LOCK"
  done
  printf '%s %s %s\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$what" >"$DEPLOY_LOCK/owner"
  trap release_deploy_lock EXIT
}
