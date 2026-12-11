#!/usr/bin/env bash
# Checks that release <version> is what the stack serves (W11, M1 exit). Run by deploy.sh after every switch; safe
# to run any time. Exit code = number of failed checks.
#
#   - the image label org.opencontainers.image.revision (the commit the images were built from) =
#     GET /api/health `version` through nginx = release.json `commit` through nginx;
#   - nginx serves `current` = <version>, and every remote listed in release.json has its remoteEntry.js;
#   - the empty module (ping) answers through nginx;
#   - inside the network GET /api/health/ready is UP (Mongo + Keycloak); from outside /api/health/ready is 404;
#   - the index migrations are recorded in Mongo (platform_migrations, as the application user);
#   - every service with a healthcheck (clamd included: file checks depend on it, #304) is `healthy`, waiting up to
#     HEALTH_WAIT_S seconds (default 180, clamd's start_period is 120) for services still starting; the failing
#     service is named;
#   - the app container runs as a non-root user.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA="$(cd "$HERE/.." && pwd)"
ENV_FILE="${ENV_FILE:-$INFRA/staging.env}"
VERSION="${1:?usage: verify.sh <version>}"
dc() { MISH_VERSION="$VERSION" "$HERE/compose.sh" "$@"; }
env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
BASE="$(env_value EXTERNAL_BASE_URL)"
MISH_REGISTRY="${MISH_REGISTRY:-$(env_value MISH_REGISTRY)}"

# check(), health_of() and wait_services_healthy() live in verify-lib.sh so tools/ci can run them against stubs.
# shellcheck source=verify-lib.sh
. "$HERE/verify-lib.sh"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
dc exec -T nginx cat /etc/nginx/ssl/fullchain.pem >"$TMP/ca.pem"
CURL=(curl -sS --max-time 15 --cacert "$TMP/ca.pem")

REVISION="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${MISH_REGISTRY}mish-app:$VERSION" 2>/dev/null)"
WEB_REVISION="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${MISH_REGISTRY}mish-web:$VERSION" 2>/dev/null)"
HEALTH="$("${CURL[@]}" "$BASE/api/health")"
RELEASE="$("${CURL[@]}" "$BASE/release.json")"
echo "== verify $VERSION at $BASE"
echo "  image revision: ${REVISION:-?} | GET /api/health: $HEALTH"
echo "  GET /release.json: $(jq -c . <<<"$RELEASE" 2>/dev/null || echo "$RELEASE")"

check "app and web images were built from the same full commit" \
  bash -c '[[ "$1" =~ ^[0-9a-f]{40}$ ]] && [ "$1" = "$2" ]' _ "$REVISION" "$WEB_REVISION"
check "GET /api/health is UP and its version is the commit ($REVISION)" \
  test "$(jq -r '"\(.status) \(.version)"' <<<"$HEALTH" 2>/dev/null)" = "UP $REVISION"
check "release.json is version $VERSION from commit $REVISION" \
  test "$(jq -r '"\(.version) \(.commit)"' <<<"$RELEASE" 2>/dev/null)" = "$VERSION $REVISION"
check "the volume's current release is $VERSION" \
  test "$(dc run --rm -T release current | tr -d '\r')" = "$VERSION"
REMOTES="$(jq -r '.remotes[]?' <<<"$RELEASE" 2>/dev/null)"
check "release.json lists remotes ($(echo $REMOTES))" test -n "$REMOTES"
for remote in $REMOTES; do
  check "remote $remote: remoteEntry.js 200" \
    test "$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$BASE/remotes/$remote/remoteEntry.js")" = 200
done
check "the empty module answers: GET /api/ping is {\"pong\":true}" \
  test "$("${CURL[@]}" "$BASE/api/ping" | jq -c . 2>/dev/null)" = '{"pong":true}'
check "the shell page is served (200, <title>)" bash -c 'grep -q "<title>" <<<"$1"' _ "$("${CURL[@]}" "$BASE/")"

READY="$(dc exec -T app wget -q -O - http://127.0.0.1:3000/api/health/ready 2>/dev/null)"
echo "  inside the network GET /api/health/ready: $READY"
check "ready is UP (Mongo and Keycloak reachable)" test "$(jq -r .status <<<"$READY" 2>/dev/null)" = UP
check "ready is not reachable from outside (404)" \
  test "$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$BASE/api/health/ready")" = 404

MIGRATIONS="$(dc exec -T mongo mongosh --quiet --norc "mongodb://mongo:27017/$(env_value MONGO_DB)?replicaSet=rs0" --eval '
  db.auth(process.env.MONGO_APP_USER, process.env.MONGO_APP_PASSWORD);
  print(db.getCollection("platform_migrations").countDocuments())' 2>/dev/null | tail -1)"
check "index migrations recorded in platform_migrations ($MIGRATIONS)" bash -c '[ "${1:-0}" -ge 1 ]' _ "$MIGRATIONS"
APP_UID="$(dc exec -T app id -u 2>/dev/null | tr -d '\r')"
check "the app process runs as a non-root user (uid $APP_UID)" bash -c '[ -n "$1" ] && [ "$1" != 0 ]' _ "$APP_UID"
for image in app web; do
  # No package managers in the runtime images (DEVCR-V4 N1): nothing there may install or fetch code.
  tools="$(docker run --rm --entrypoint sh "${MISH_REGISTRY}mish-$image:$VERSION" -c 'for t in npm npx yarn yarnpkg corepack; do command -v $t; done' 2>/dev/null | tr '\n' ' ')"
  check "image mish-$image:$VERSION has no npm/yarn/corepack${tools:+ (found: $tools)}" test -z "$tools"
  user="$(docker image inspect -f '{{.Config.User}}' "${MISH_REGISTRY}mish-$image:$VERSION" 2>/dev/null)"
  check "image mish-$image:$VERSION declares a non-root USER ($user)" bash -c '[ -n "$1" ] && [[ ! "$1" =~ ^(root|0)(:|$) ]]' _ "$user"
done
# Every process of every long-running service runs as non-root, except two documented ones (docs/runbooks/deploy.md,
# threat model T-X-02): the clamav image's `tail -f /dev/null` and the infra/clamd/supervise.sh wrapper that ends the
# container when clamd dies (#304); clamd and freshclam themselves run as clamav. nginx has no exception since W15: the stock nginx image runs with `user: 101:101`
# (infra/compose.yaml), master process included.
root_exception() { # <service> <args>
  case "$1" in
    clamd) [[ "$2" == tail* || "$2" == "/bin/bash /usr/local/bin/clamd-supervise.sh" ]] ;;
    *) false ;;
  esac
}
# Every long-running service of the configuration (those with a restart policy; the one-shot init containers and the
# `release` tool have none), not only the ones that happen to run: a restarting or exited service fails here instead
# of silently dropping out of the check (DEVCR-V4 m5).
SERVICES="$(dc config --format json | jq -r '.services | to_entries[] | select(.value.restart != null and .value.restart != "no") | .key' | sort)"
RUNNING="$(dc ps --status running --services | sort)"
check "long-running services: $(echo $SERVICES)" test -n "$SERVICES"
# Every service that has a healthcheck must be `healthy`, not only running (#304, verify-lib.sh).
HEALTH_WAIT_S="${HEALTH_WAIT_S:-180}"
wait_services_healthy
# stdin: "pid ppid uid args" lines; stdout: "pid uid args" of the processes descending from (or being) pid $1.
service_tree() {
  awk -v main="$1" '
    { pid[NR] = $1; parent[$1] = $2; line[NR] = $0 }
    END {
      for (i = 1; i <= NR; i++) {
        p = pid[i]; ok = 0
        for (hop = 0; hop < 64 && p != ""; hop++) { if (p == main) { ok = 1; break } p = parent[p] }
        if (ok) { rest = line[i]; sub(/^[ ]*[^ ]+[ ]+[^ ]+[ ]+/, "", rest); print pid[i] " " rest }
      }
    }'
}
for service in $SERVICES; do
  if ! grep -qx "$service" <<<"$RUNNING"; then
    check "service $service is running" false
    continue
  fi
  cid="$(dc ps -q "$service")"
  roots="" allowed="" count=0
  # Only the service's own process tree (descendants of the container's main process). Healthcheck probes and
  # `docker exec` sessions (this script's own included) are separate, short-lived and run as the image's default
  # user; a mongosh healthcheck caught mid-run as root once failed a deploy here (W11 round 4).
  main_pid="$(docker inspect -f '{{.State.Pid}}' "$cid")"
  # The healthcheck can pass up to a second before the clamav image's /init has exec'd its final `tail`; until then
  # its `sh /init` (and a `sleep 1`) are root processes of the tree. Wait (bounded) until they are gone.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    docker top "$cid" -eo pid,ppid,uid,args 2>/dev/null | tail -n +2 | service_tree "$main_pid" | init_running || break
    sleep 1
  done
  while read -r _pid uid args; do
    count=$((count + 1))
    [ "$uid" = 0 ] || continue
    if root_exception "$service" "$args"; then allowed="${args:0:30}"; else roots+="[$args] "; fi
  done < <(docker top "$cid" -eo pid,ppid,uid,args 2>/dev/null | tail -n +2 | service_tree "$main_pid")
  check "service $service: $count processes, ${allowed:+only the documented exception as root ($allowed), }none other as root${roots:+ (root: $roots)}" \
    bash -c '[ "$1" -gt 0 ] && [ -z "$2" ]' _ "$count" "$roots"
done

if [ "$FAILED" -eq 0 ]; then echo "VERIFY OK"; else echo "VERIFY FAILED: $FAILED check(s)"; fi
exit "$FAILED"
