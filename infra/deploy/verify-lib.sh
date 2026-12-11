# shellcheck shell=bash
# Helpers of verify.sh, in their own file so that tools/ci (clamd-recovery.test.ts) can run them against stubs.
# Expects the caller to provide dc() (compose with the release's files) and HEALTH_WAIT_S.

FAILED=0
check() { local d="$1"; shift; if "$@"; then printf '  ok    %s\n' "$d"; else printf '  FAIL  %s\n' "$d"; FAILED=$((FAILED + 1)); fi; }

# Every service that has a healthcheck must be `healthy`, not only running: a clamd killed inside a running container
# (kernel OOM) stayed `unhealthy` for 18 h behind a green deploy (#304). Services still starting get HEALTH_WAIT_S
# seconds; a failing one is named with its state.
health_of() { docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$1" 2>/dev/null; }

wait_services_healthy() {
  local hc_services deadline service cid state
  hc_services="$(dc config --format json | jq -r '.services | to_entries[] | select((.value.healthcheck // null) != null and (.value.healthcheck.disable // false) != true) | .key' | sort)"
  check "services with a healthcheck: $(echo $hc_services)" test -n "$hc_services"
  deadline=$((SECONDS + HEALTH_WAIT_S))
  for service in $hc_services; do
    cid="$(dc ps -q "$service" 2>/dev/null | head -1)"
    state="not running"
    while :; do
      [ -n "$cid" ] && state="$(health_of "$cid")"
      [ "$state" = "running healthy" ] && break
      [ "$SECONDS" -ge "$deadline" ] && break
      sleep 2
      cid="$(dc ps -q "$service" 2>/dev/null | head -1)"
    done
    check "service $service is healthy (${state})" test "$state" = "running healthy"
  done
}

# stdin: service_tree lines "pid uid args". Succeeds while the clamav image's `sh /init` is still among them, i.e.
# before it has exec'd its final `tail` (its `sleep 1` poll then runs as root too).
init_running() { grep -qE '^[0-9]+ [0-9]+ sh /init'; }
