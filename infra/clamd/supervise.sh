#!/bin/bash
# Entrypoint of the clamd service (#304): runs the image's own /init (freshclam, signature download, clamd) and ends
# the container as soon as clamd is gone, so the restart policy (restart: unless-stopped) brings the service back.
#
# Why: the image's /init ends in `exec tail -f /dev/null`. When the kernel OOM-killed clamd, that tail kept the
# container "running" for ~18 h while the healthcheck said unhealthy and nothing acted on it (Docker only restarts
# on exit, never on unhealthy). Now PID 1 is this script; it watches clamd and exits 1 when it has ended.
#
# clamd is a child of /init, which has become that tail and never reaps it: a dead clamd stays a zombie (state Z),
# so `kill -0` and `tail --pid` would still see it alive. The state in /proc/<pid>/stat is what counts.
#
# Root processes this adds (verify.sh root_exception, docs/runbooks/deploy.md "Výjimky bez roota", threat model
# T-X-02): this script, while /init is still starting also `sh /init`; the image's own `tail` stays. clamd and
# freshclam run as clamav.
# The wait between checks is `read -t` on a FIFO, a bash builtin: no `sleep` processes in the running container.
set -u

POLL_S="${CLAMD_SUPERVISE_POLL_S:-5}"

"${CLAMD_SUPERVISE_INIT:-/init}" &   # the override is for the test (tools/ci clamd-recovery.test.ts)
init=$!
# As PID 1 this shell has no default action for SIGTERM, so `docker stop` would wait out its timeout. The trap ends
# /init (by then the image's `tail`) and the container at once; clamd and freshclam go with the container's PID
# namespace teardown.
trap 'kill "$init" 2>/dev/null; exit 143' TERM INT

fifo="$(mktemp -u)"
mkfifo "$fifo"
exec 3<>"$fifo"
rm -f "$fifo"
nap() { read -r -t "$1" -u 3 _ || true; }

# Is process $1 a live (not zombie) clamd? A reused pid fails the name check.
is_live_clamd() {
  local comm stat
  read -r comm <"/proc/$1/comm" 2>/dev/null || return 1
  [ "$comm" = clamd ] || return 1
  stat="$(<"/proc/$1/stat")" 2>/dev/null || return 1
  [[ "${stat##*) }" != [ZX]* ]]
}

# PID of the first live clamd process, empty when there is none.
clamd_pid() {
  local dir
  for dir in /proc/[0-9]*; do
    if is_live_clamd "${dir#/proc/}"; then echo "${dir#/proc/}"; return 0; fi
  done
  return 1
}

# Wait for clamd to appear. /init may download the signatures first (minutes on a cold start) and exits on its own,
# with its own status, when that or the start of clamd fails.
until pid="$(clamd_pid)"; do
  if ! kill -0 "$init" 2>/dev/null; then wait "$init"; exit $?; fi
  nap 1
done
echo "clamd-supervise: clamd is process $pid"

# Watch only this process: a second clamd (an operator's `docker exec … clamd --version`) must neither keep a dead
# one "alive" nor end the container when it exits.
while is_live_clamd "$pid"; do nap "$POLL_S"; done
echo "clamd-supervise: clamd (process $pid) has ended, exiting so the container is restarted" >&2
kill "$init" 2>/dev/null
exit 1
