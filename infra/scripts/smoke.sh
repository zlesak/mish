#!/usr/bin/env bash
# Smoke test of the running infra stack (infra/compose.yaml). Proves what the platform promises the
# application, not merely that containers are up:
#
#   1. MongoDB is a replica set with a PRIMARY, and a transaction across two collections commits
#      (and an aborted one leaves nothing behind) — as the application user, not root.
#   2. alice (and the second teacher dana) log in through nginx and the token carries realm role `teacher`, issued for the
#      public URL; 6 wrong passwords lock the account (brute-force detection), unlock restores it;
#      a forged X-Forwarded-For does not reach Keycloak's records; the SPA client accepts the
#      gateway's redirect URI.
#   3. nginx: security headers (HSTS, CSP without 'unsafe-inline', X-Frame-Options, nosniff,
#      Referrer-Policy, Permissions-Policy) on pages, release assets and /api; release caching
#      (no-cache for fixed names, immutable for hashed assets, 404 for missing assets); robots.txt;
#      /api via the app upstream; Keycloak admin and master realm hidden (nginx's own 404 in every spelling, #369); foreign Host refused;
#      HTTP redirected to the public URL.
#   4. clamd, reached over the network with the INSTREAM protocol like the application will,
#      detects EICAR, accepts a 150 MB stream and refuses one over its StreamMaxLength.
#   5. nginx follow-ups (W11): gzip for JS/CSS/JSON/SVG and proxied JSON, never for text/event-stream; the SSE
#      location is unbuffered and outlives the 15 s heartbeat (real template in front of infra/scripts/sse-probe.mjs);
#      .glb served as model/gltf-binary; only /api/health is public, /api/health/* answers 404.
#   6. Rate limits answer 429 for login (exactly at the limit read from the running config, per peer address even
#      with a different X-Forwarded-For per request, for every spelling of the login endpoints), upload, the Moodle
#      import (its own zone: not refused right after the upload flood, #356), quiz start
#      and quiz submission floods (run last: they exhaust the zones for a few seconds).
#
# Usage: docker compose -f infra/compose.yaml up -d --wait && infra/scripts/smoke.sh
# Needs: docker compose, curl, jq, python3. Reads infra/.env. Exit code = number of failed checks.
# A probe that could not connect (or verify the certificate) is one failed check naming that error; the checks it would
# have measured are not run. Once a release is deployed, the checks that use the placeholder's own files are skipped:
# cache headers, security headers, gzip and MIME types of hashed files and remotes are then not checked, neither here nor
# by infra/deploy/verify.sh (of a release's files it asks only that each remoteEntry.js and the shell page are served).
set -euo pipefail

INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$INFRA/.env}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (cp infra/.env.example infra/.env)" >&2; exit 2; }
# Read KEY=VALUE lines like compose does, without evaluating them as shell (values contain spaces).
while IFS= read -r line || [ -n "$line" ]; do
  [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
  value="${line#*=}"; value="${value%\"}"; value="${value#\"}"
  export "${line%%=*}=$value"
done < "$ENV_FILE"

BASE="${EXTERNAL_BASE_URL:?}"
HTTP_PORT="${HTTP_PORT:-9080}"
dc() { docker compose -f "$INFRA/compose.yaml" --env-file "$ENV_FILE" "$@"; }

TMP="$(mktemp -d)"
FAILED=0
ALICE_ID=""
cleanup() {
  # Never leave alice locked, whatever failed above.
  if [ -n "$ALICE_ID" ]; then kc delete "attack-detection/brute-force/users/$ALICE_ID" -r mish >/dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; FAILED=$((FAILED + 1)); }
check() { # check <description> <command...>
  local d="$1"; shift
  if "$@"; then pass "$d"; else fail "$d"; fi
}
# shellcheck source=smoke-lib.sh
. "$INFRA/scripts/smoke-lib.sh"

# The gateway's own certificate is the trust anchor, so curl verifies TLS instead of using -k.
dc exec -T nginx cat /etc/nginx/ssl/fullchain.pem > "$TMP/ca.pem"
CURL=(curl -sS --max-time 20 --cacert "$TMP/ca.pem")

# --------------------------------------------------------------------------------------------------
echo "== MongoDB replica set and transactions"
# Credentials are read from the mongo container's own environment (process.env), so no password
# appears on a command line.
RS_STATE="$(dc exec -T mongo mongosh --quiet --norc --eval \
  'db.getSiblingDB("admin").auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
   const s = rs.status(); print(JSON.stringify({set: s.set, members: s.members.map(m => ({name: m.name, stateStr: m.stateStr}))}))' 2>&1 || true)"
echo "  rs.status(): $RS_STATE"
check "replica set rs0 has a PRIMARY" \
  test "$(jq -r '[.set, (.members[] | select(.stateStr == "PRIMARY") | .name)] | join(" ")' <<<"$RS_STATE" 2>/dev/null)" = "rs0 mongo:27017"

TXN="$(dc exec -T mongo mongosh --quiet --norc "mongodb://mongo:27017/$MONGO_DB?replicaSet=rs0" --eval '
  db.auth(process.env.MONGO_APP_USER, process.env.MONGO_APP_PASSWORD);
  const a = db.getCollection("smoke_txn_a"), b = db.getCollection("smoke_txn_b");
  const committed = new ObjectId(), aborted = new ObjectId();
  const session = db.getMongo().startSession();
  const sa = session.getDatabase(db.getName()).getCollection(a.getName());
  const sb = session.getDatabase(db.getName()).getCollection(b.getName());
  let result = {};
  try {
    session.startTransaction({ writeConcern: { w: "majority" } });
    sa.insertOne({ _id: committed });
    sb.insertOne({ _id: committed });
    result.insideBeforeCommitVisibleOutside = a.countDocuments({ _id: committed });
    session.commitTransaction();
    result.committed = [a.countDocuments({ _id: committed }), b.countDocuments({ _id: committed })];

    session.startTransaction();
    sa.insertOne({ _id: aborted });
    sb.insertOne({ _id: aborted });
    session.abortTransaction();
    result.aborted = [a.countDocuments({ _id: aborted }), b.countDocuments({ _id: aborted })];
  } catch (e) {
    result.error = e.message;
  } finally {
    session.endSession();
    a.drop(); b.drop();
  }
  print(JSON.stringify(result))' 2>&1 || true)"
echo "  transaction: $TXN"
check "transaction across 2 collections commits (as app user)" \
  test "$(jq -c '.committed' <<<"$TXN" 2>/dev/null)" = "[1,1]"
check "uncommitted writes are invisible outside the transaction" \
  test "$(jq -c '.insideBeforeCommitVisibleOutside' <<<"$TXN" 2>/dev/null)" = "0"
check "aborted transaction leaves both collections untouched" \
  test "$(jq -c '.aborted' <<<"$TXN" 2>/dev/null)" = "[0,0]"

# --------------------------------------------------------------------------------------------------
echo "== Keycloak through nginx"
TOKEN_URL="$BASE/auth/realms/mish/protocol/openid-connect/token"
login() { # login <user> <password> [curl args…] -> prints HTTP status, body in $TMP/login.json
  local user="$1" password="$2"; shift 2
  "${CURL[@]}" -o "$TMP/login.json" -w '%{http_code}' -d grant_type=password -d client_id=mish-e2e \
    --data-urlencode "username=$user" --data-urlencode "password=$password" "$@" "$TOKEN_URL"
}
FORGED_IP=203.0.113.66   # TEST-NET-3, never a real client
jwt_payload() { python3 -c 'import sys,json,base64; p=sys.argv[1].split(".")[1]; print(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)).decode())' "$1"; }

# Admin operations go through kcadm.sh inside the container: the admin API is not exposed on nginx.
dc exec -T keycloak /opt/keycloak/bin/kcadm.sh config credentials --config /tmp/kcadm.config \
  --server http://localhost:8080/auth --realm master \
  --user "$KEYCLOAK_ADMIN_USER" --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null 2>&1
kc() { dc exec -T keycloak /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
ALICE_ID="$(kc get users -r mish -q username=alice -q exact=true --fields id | jq -r '.[0].id')"
kc delete "attack-detection/brute-force/users/$ALICE_ID" -r mish >/dev/null   # start from a clean count

STATUS="$(login alice password)"
check "alice logs in with the right password (HTTP $STATUS)" test "$STATUS" = 200
if [ "$STATUS" = 200 ]; then
  PAYLOAD="$(jwt_payload "$(jq -r .access_token "$TMP/login.json")")"
  echo "  access token: $(jq -c '{iss, azp, aud, preferred_username, realm_access}' <<<"$PAYLOAD")"
  check "token realm_access.roles contains teacher" \
    test "$(jq '.realm_access.roles | index("teacher") != null' <<<"$PAYLOAD")" = true
  check "token issuer is the public URL" \
    test "$(jq -r .iss <<<"$PAYLOAD")" = "$BASE/auth/realms/mish"
fi
# dana: the second teacher (M2-1), so D1 "foreign content only for the owner and the admin" is testable teacher vs
# teacher (alice owns, dana does not).
STATUS="$(login dana password)"
check "dana logs in (HTTP $STATUS)" test "$STATUS" = 200
if [ "$STATUS" = 200 ]; then
  PAYLOAD="$(jwt_payload "$(jq -r .access_token "$TMP/login.json")")"
  check "dana's token realm_access.roles contains teacher and not admin" \
    test "$(jq '(.realm_access.roles | index("teacher") != null) and (.realm_access.roles | index("admin") == null)' <<<"$PAYLOAD")" = true
fi

# Space the attempts beyond quickLoginCheckMilliSeconds (1 s), so the lock comes from
# failureFactor, not from the separate "too fast" rule. Each attempt also carries a forged
# X-Forwarded-For: nginx must replace it, so Keycloak records the real peer address.
for i in 1 2 3 4 5 6; do
  STATUS="$(login alice "wrong-password-$i" -H "X-Forwarded-For: $FORGED_IP" -H "Forwarded: for=$FORGED_IP")"
  echo "  wrong password #$i -> HTTP $STATUS $(jq -c '{error, error_description}' "$TMP/login.json")"
  sleep 1.2
done
LOCK="$(kc get "attack-detection/brute-force/users/$ALICE_ID" -r mish)"
echo "  attack-detection: $(jq -c . <<<"$LOCK")"
check "6 wrong passwords lock alice" test "$(jq .disabled <<<"$LOCK")" = true
LAST_IP="$(jq -r '.lastIPFailure // ""' <<<"$LOCK")"
check "forged X-Forwarded-For is not what Keycloak records (lastIPFailure=$LAST_IP)" \
  bash -c '[ -n "$1" ] && [ "$1" != "$2" ]' _ "$LAST_IP" "$FORGED_IP"
STATUS="$(login alice password)"
check "locked alice is refused even with the right password (HTTP $STATUS)" test "$STATUS" != 200
kc delete "attack-detection/brute-force/users/$ALICE_ID" -r mish >/dev/null
STATUS="$(login alice password)"
check "after unlock alice logs in again (HTTP $STATUS)" test "$STATUS" = 200
AUTH_URL="$BASE/auth/realms/mish/protocol/openid-connect/auth?client_id=mish-spa&response_type=code&scope=openid&code_challenge=0123456789abcdefghij0123456789abcdefghij012&code_challenge_method=S256&redirect_uri=$(jq -rn --arg u "$BASE/" '$u|@uri')"
check "mish-spa accepts the gateway's redirect URI ($BASE/*) and shows the login form" \
  bash -c 'grep -q "id=\"kc-form-login\"" <<<"$1"' _ "$("${CURL[@]}" "$AUTH_URL")"

# --------------------------------------------------------------------------------------------------
echo "== nginx: headers and routing"
headers() { "${CURL[@]}" -o /dev/null -D - "$1" | tr -d '\r'; }
hval() { grep -i "^$1:" <<<"$2" | head -1 | cut -d: -f2- | sed 's/^ *//'; }
hcount() { grep -ci "^$1:" <<<"$2" || true; }
status() { "${CURL[@]}" -o /dev/null -w '%{http_code}' "$@"; }

# security_headers <label> <headers> [page|document]: the common set on every response; with "page", also
# the page policy (CSP, X-Frame-Options) that frontend files and the API carry; "document" (the HTML of location /) is
# the same policy plus script-src 'wasm-unsafe-eval' for the Meshopt decoder (M2-12), which "page" must not have.
security_headers() {
  local label="$1" h="$2" csp
  check "$label: Strict-Transport-Security max-age >= 1 year, once" bash -c \
    '[[ "$1" =~ max-age=([0-9]+) ]] && [ "${BASH_REMATCH[1]}" -ge 31536000 ] && [ "$2" = 1 ]' \
    _ "$(hval Strict-Transport-Security "$h")" "$(hcount Strict-Transport-Security "$h")"
  check "$label: X-Content-Type-Options: nosniff" test "$(hval X-Content-Type-Options "$h")" = nosniff
  check "$label: Referrer-Policy" test "$(hval Referrer-Policy "$h")" = strict-origin-when-cross-origin
  check "$label: Permissions-Policy" bash -c 'grep -q "camera=()" <<<"$1"' _ "$(hval Permissions-Policy "$h")"
  [ "${3:-}" = page ] || [ "${3:-}" = document ] || return 0
  csp="$(hval Content-Security-Policy "$h")"
  # Quoted tokens: 'wasm-unsafe-eval' (documents) contains the letters of unsafe-eval but is not 'unsafe-eval'.
  check "$label: CSP present, without 'unsafe-inline'/'unsafe-eval'" \
    bash -c '[ -n "$1" ] && ! grep -q "'"'"'unsafe-inline'"'"'\|'"'"'unsafe-eval'"'"'" <<<"$1"' _ "$csp"
  local scripts="script-src 'self';"
  [ "$3" = document ] && scripts="script-src 'self' 'wasm-unsafe-eval';"
  check "$label: CSP $scripts base-uri 'none', frame-ancestors 'none'" bash -c \
    'grep -qF "$2" <<<"$1" && grep -q "base-uri '"'"'none'"'"'" <<<"$1" && grep -q "frame-ancestors '"'"'none'"'"'" <<<"$1"' _ "$csp" "$scripts"
  check "$label: X-Frame-Options: DENY" test "$(hval X-Frame-Options "$h")" = DENY
}

H="$(headers "$BASE/")"
sed 's/^/  /' <<<"$H"
security_headers "/" "$H" document
check "/: text/html; charset=utf-8" test "$(hval Content-Type "$H")" = "text/html; charset=utf-8"
check "/: Cache-Control no-cache (the shell entry point is always revalidated)" test "$(hval Cache-Control "$H")" = no-cache
check "index.html: Cache-Control no-cache" test "$(hval Cache-Control "$(headers "$BASE/index.html")")" = no-cache
# M2-12: the shell's document (/, /index.html, client routes) has the document policy ('wasm-unsafe-eval'); the other
# root files of a release (page-init.js, mf-manifest.json) keep the page policy (DEVCR-M2-12 MAJOR-2).
security_headers "/index.html" "$(headers "$BASE/index.html")" document
security_headers "/some/client/route" "$(headers "$BASE/some/client/route")" document
check_release_root_files

API_H="$(headers "$BASE/api/health")"
security_headers "/api/health" "$API_H" page
API="$("${CURL[@]}" "$BASE/api/health")"
echo "  GET /api/health -> $API"
check "/api is proxied to the app upstream" test "$(jq -r .status <<<"$API")" = UP

# Release assets. The placeholder release carries a hashed stylesheet and a fake remote
# (remotes/placeholder/) so these rules are exercised before the real shell exists.
if [ "$CURRENT_RELEASE" = placeholder ]; then
  CSS_PATH="$("${CURL[@]}" "$BASE/" | grep -o '/static/css/[^"]*\.css' | head -1 || true)"
  EXPOSE_PATH="/remotes/placeholder/static/js/$(dc exec -T nginx ls /srv/releases/current/remotes/placeholder/static/js | head -1 | tr -d '\r')"
  IMMUTABLE="public, max-age=31536000, immutable"
  for path in "$CSS_PATH" "$EXPOSE_PATH"; do
    H="$(headers "$BASE$path")"
    echo "  $path -> $(head -1 <<<"$H") | $(hval Content-Type "$H") | $(hval Cache-Control "$H")"
    check "$path: 200, immutable" bash -c '[[ "$1" == "HTTP/2 200"* ]] && [ "$2" = "$3" ]' _ "$(head -1 <<<"$H")" "$(hval Cache-Control "$H")" "$IMMUTABLE"
    security_headers "$path" "$H" page
  done
  for path in /remotes/placeholder/remoteEntry.js /remotes/placeholder/mf-manifest.json; do
    H="$(headers "$BASE$path")"
    echo "  $path -> $(head -1 <<<"$H") | $(hval Content-Type "$H") | $(hval Cache-Control "$H")"
    check "$path: 200, no-cache (fixed name, must follow a release switch)" \
      bash -c '[[ "$1" == "HTTP/2 200"* ]] && [ "$2" = no-cache ]' _ "$(head -1 <<<"$H")" "$(hval Cache-Control "$H")"
    security_headers "$path" "$H" page
  done
  check "remoteEntry.js is served as JavaScript" bash -c '[[ "$1" == *javascript* ]]' _ "$(hval Content-Type "$(headers "$BASE/remotes/placeholder/remoteEntry.js")")"
else
  echo "  (skip, current is $CURRENT_RELEASE: cache headers, security headers, gzip and MIME types of its hashed files and remotes are not checked)"
fi
for path in /static/js/missing.0000.js /remotes/placeholder/static/js/missing.0000.js /remotes/nope/remoteEntry.js; do
  check "missing asset $path -> 404, not the shell's index.html" test "$(status "$BASE$path")" = 404
  check "missing asset $path: the 404 is not marked immutable" \
    bash -c '! grep -qi "^cache-control:.*immutable" <<<"$1"' _ "$(headers "$BASE$path")"
done
check "unknown client route falls back to the shell's index.html" \
  bash -c 'grep -q "<title>MISH" <<<"$1"' _ "$("${CURL[@]}" "$BASE/some/client/route")"
# W10: the silent-renew callback page is the only thing the shell may frame (frame-ancestors 'self',
# X-Frame-Options SAMEORIGIN); every other page keeps 'none' / DENY. The placeholder release carries both files.
for path in /auth-callback.html /auth-callback.js; do
  H="$(headers "$BASE$path")"
  echo "  $path -> $(head -1 <<<"$H") | $(hval Content-Security-Policy "$H")"
  check "$path: 200, CSP frame-ancestors 'self' and X-Frame-Options SAMEORIGIN, no-cache" bash -c \
    '[[ "$1" == "HTTP/2 200"* ]] && grep -q "frame-ancestors '"'"'self'"'"'" <<<"$2" && [ "$3" = SAMEORIGIN ] && [ "$4" = no-cache ] && [ "$5" = 1 ]' \
    _ "$(head -1 <<<"$H")" "$(hval Content-Security-Policy "$H")" "$(hval X-Frame-Options "$H")" "$(hval Cache-Control "$H")" \
    "$(hcount Content-Security-Policy "$H")"
done
for path in / /index.html /some/client/route /auth-callback.htm /Auth-Callback.html /api/health; do
  H="$(headers "$BASE$path")"
  check "$path: frame-ancestors 'none' and X-Frame-Options DENY (only the callback may be framed)" bash -c \
    'grep -q "frame-ancestors '"'"'none'"'"'" <<<"$1" && ! grep -q "frame-ancestors '"'"'self'"'"'" <<<"$1" && [ "$2" = DENY ]' \
    _ "$(hval Content-Security-Policy "$H")" "$(hval X-Frame-Options "$H")"
done
check "robots.txt disallows /api/" bash -c 'grep -qx "Disallow: /api/" <<<"$1"' _ "$("${CURL[@]}" "$BASE/robots.txt")"

for path in /auth/admin/ /auth/realms/master /auth/realms/master/ /auth/realms/master/.well-known/openid-configuration; do
  check "Keycloak $path is not exposed (404)" test "$(status "$BASE$path")" = 404
done
# #369: every spelling of the admin path and the master realm gets nginx's own 404 page, never a Keycloak answer
# (Keycloak redirects /auth/admin to its console and answers JSON). --path-as-is sends // and ./.. unchanged.
for path in /auth/admin "/auth/admin?x=1" /auth/admin/master/console/ /auth//admin /auth/%61dmin /auth/./admin \
  /auth/x/../admin "/auth/admin;x=1" /auth/admin%3Bx/master/console/ /auth/Admin /auth/ADMIN/realms/mish \
  "/auth/realms/master;x/" /auth/realms/MASTER/; do
  R="$("${CURL[@]}" --path-as-is -w '\n%{http_code}' "$BASE$path" || true)"
  check "Keycloak $path is answered 404 by nginx itself" \
    bash -c '[ "$(tail -1 <<<"$1")" = 404 ] && grep -q "<center>nginx</center>" <<<"$1"' _ "$R"
done
KC_H="$(headers "$BASE/auth/realms/mish/.well-known/openid-configuration")"
security_headers "Keycloak discovery" "$KC_H"
check "Host header other than ${EXTERNAL_HOSTNAME} is refused (421)" \
  test "$(status -H 'Host: evil.example' "$BASE/")" = 421
REDIRECT="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "http://localhost:$HTTP_PORT/x?y=1")"
check "HTTP redirects to the public HTTPS URL ($REDIRECT)" test "$REDIRECT" = "301 $BASE/x?y=1"

# --------------------------------------------------------------------------------------------------
echo "== nginx: compression, MIME types, health probes, SSE (W11)"
if [ "$CURRENT_RELEASE" = placeholder ]; then
  # The placeholder release carries static/probe/probe.0000w11.* (each over gzip_min_length).
  gz() { "${CURL[@]}" -o /dev/null -D - -H 'Accept-Encoding: gzip' "$1" | tr -d '\r'; }
  for ext in js css json svg; do
    H="$(gz "$BASE/static/probe/probe.0000w11.$ext")"
    echo "  probe.$ext -> $(hval Content-Type "$H") | Content-Encoding: $(hval Content-Encoding "$H")"
    check "static .$ext is sent gzip-compressed" test "$(hval Content-Encoding "$H")" = gzip
  done
  check "static .js keeps its JavaScript type (the MIME map is still the image's)" \
    bash -c '[[ "$1" == application/javascript* ]]' _ "$(hval Content-Type "$(headers "$BASE/static/probe/probe.0000w11.js")")"
  check "static .glb is model/gltf-binary" \
    test "$(hval Content-Type "$(headers "$BASE/static/probe/probe.0000w11.glb")")" = model/gltf-binary
fi

check "/api/health answers from outside (200)" test "$(status "$BASE/api/health")" = 200
for path in /api/health/ready /api/health/live /api/health/ /api/health/%72eady "/api/health/ready?x=1" \
  /api/Health/ready /api/HEALTH/live /API/HEALTH/READY; do
  check "$path is not reachable from outside (404)" test "$(status "$BASE$path")" = 404
done

# SSE: the real template in a second nginx container (same volumes as the stack's nginx, same network) in front of
# infra/scripts/sse-probe.mjs instead of the app, because the placeholder app cannot stream. ~22 s.
NGINX_CID="$(dc ps -q nginx)"
NET="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$NGINX_CID" | awk '{print $1}')"
PROBE="smoke-sse-probe-$$"
GATE="smoke-sse-nginx-$$"
NODE_IMAGE="node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5"
sse_cleanup() { docker rm -f "$PROBE" "$GATE" >/dev/null 2>&1 || true; }
trap 'sse_cleanup; cleanup' EXIT
docker run -d --rm --name "$PROBE" --network "$NET" -v "$INFRA/scripts:/scripts:ro" "$NODE_IMAGE" \
  node /scripts/sse-probe.mjs serve 3000 >/dev/null
docker run -d --rm --name "$GATE" --network "$NET" --volumes-from "$NGINX_CID" \
  -e EXTERNAL_BASE_URL="$BASE" -e EXTERNAL_HOSTNAME="$EXTERNAL_HOSTNAME" -e APP_UPSTREAM="$PROBE:3000" \
  -e KEYCLOAK_UPSTREAM=keycloak:8080 \
  -e 'NGINX_ENVSUBST_FILTER=^(EXTERNAL_BASE_URL|EXTERNAL_HOSTNAME|APP_UPSTREAM|KEYCLOAK_UPSTREAM)$' \
  --user 101:101 --read-only --tmpfs /run:uid=101,gid=101 --tmpfs /var/cache/nginx:uid=101,gid=101 \
  --tmpfs /etc/nginx/conf.d:uid=101,gid=101 --tmpfs /tmp:uid=101,gid=101 \
  "$(docker inspect -f '{{.Config.Image}}' "$NGINX_CID")" >/dev/null
for _ in $(seq 1 20); do docker exec "$GATE" wget -q -O /dev/null http://127.0.0.1:8080/healthz 2>/dev/null && break; sleep 0.5; done
SSE_RC=0
SSE="$(docker exec -e PROBE_CA="$(cat "$TMP/ca.pem")" "$PROBE" node /scripts/sse-probe.mjs client "https://$GATE:8443" "$EXTERNAL_HOSTNAME" 2>&1)" || SSE_RC=$?
sse_cleanup
echo "  SSE through nginx: $SSE"
probe_unreachable "$SSE_RC" "SSE" "$SSE" || {
  check "SSE location answers 200 text/event-stream" \
    test "$(jq -r '"\(.status) \(.contentType)"' <<<"$SSE" 2>/dev/null)" = "200 text/event-stream"
  check "SSE is not compressed even when the client accepts gzip" test "$(jq -r .contentEncoding <<<"$SSE" 2>/dev/null)" = null
  check "SSE is not buffered: the first event arrives at once (< 3 s, upstream sends no X-Accel-Buffering)" \
    bash -c '[ "$1" != null ] && [ "$1" -lt 3000 ]' _ "$(jq -r .firstMs <<<"$SSE" 2>/dev/null)"
  check "SSE survives 20 s of silence (read timeout > 15 s heartbeat): the second event arrives" \
    bash -c '[ "$1" != null ] && [ "$1" -ge 19000 ]' _ "$(jq -r .secondMs <<<"$SSE" 2>/dev/null)"
  check "proxied API JSON is gzip-compressed" test "$(jq -r .jsonEncoding <<<"$SSE" 2>/dev/null)" = gzip
}

# --------------------------------------------------------------------------------------------------
echo "== clamd over the network (as the app will call it)"
# A throwaway client container on the compose network speaks INSTREAM to clamd:3310 with
# clamd-instream.pl (not clamdscan, which silently truncates the stream to its own limit).
instream() { # prints clamd's reply; exit 3 and the probe's error line when it cannot connect
  local rc=0
  dc run --rm --no-deps -T -v "$INFRA/scripts:/scripts:ro" --entrypoint perl clamd \
    /scripts/clamd-instream.pl clamd 3310 "$1" 2>"$TMP/instream.err" || rc=$?
  [ "$rc" != 3 ] || grep ' error: ' "$TMP/instream.err" || true
  return "$rc"
}
EICAR='X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
CLAMD_RC=0
OUT="$(printf '%s' "$EICAR" | instream -)" || CLAMD_RC=$?
probe_unreachable "$CLAMD_RC" "clamd" "$OUT" || {
  echo "  EICAR (68 bytes):          $OUT"
  check "clamd detects the EICAR test string" grep -q 'Eicar.* FOUND$' <<<"$OUT"
  OUT="$(instream 157286400 || true)"
  echo "  150 MiB (157286400 bytes): $OUT"
  check "clamd accepts and scans a 150 MB stream" test "$OUT" = "stream: OK"
  OUT="$(instream 178257920 || true)"
  echo "  170 MiB (178257920 bytes): $OUT"
  check "clamd refuses a stream over StreamMaxLength (the limit is real)" grep -q 'size limit exceeded' <<<"$OUT"
}

# --------------------------------------------------------------------------------------------------
echo "== Rate limits (429)"
# flood <count> <curl args…>: <count> requests over one connection, prints "<n429>/<count>".
# flood <n> <curl options…> <url>: the options once (curl applies them to every URL of the call), the URL n times.
# Repeating the options per URL would accumulate them: n Authorization headers in one request, which nginx refuses
# with 400 before any zone counts (found on the slot-B stack, M3-5 stage 2).
flood() {
  local n="$1"; shift
  local url="${@: -1}" opts=("${@:1:$#-1}") urls=() i
  for ((i = 0; i < n; i++)); do urls+=("$url"); done
  "${CURL[@]}" ${opts[@]+"${opts[@]}"} -o /dev/null -w '%{http_code}\n' "${urls[@]}" | grep -c '^429$' | sed "s|\$|/$n|" || true
}
# Login zone (T-B5-03, W15): rate-limit-probe.mjs reads rate and burst from the running nginx (nginx -T), waits for
# the zone to refill, then proves the limit exactly: every request under it passes, the first one over it is 429,
# although each request carries a different X-Forwarded-For; and every other spelling of the login endpoints lands
# in the same zone. Sized for a class behind one NAT address, not "10 a minute" (threat model T-B5-03).
LOGIN_RC=0
LOGIN="$(dc exec -T nginx nginx -T 2>/dev/null | docker run -i --rm --network "$NET" -v "$INFRA/scripts:/scripts:ro" \
  -e PROBE_CA="$(cat "$TMP/ca.pem")" "$NODE_IMAGE" node /scripts/rate-limit-probe.mjs "https://$(docker inspect -f '{{.Name}}' "$NGINX_CID" | tr -d /):8443" \
  "$EXTERNAL_HOSTNAME" mish 2>&1)" || LOGIN_RC=$?
echo "  login: $LOGIN"
probe_unreachable "$LOGIN_RC" "login rate limit" "$LOGIN" || {
  check "login zone found in the running config ($(jq -r '"rate \(.rate), burst \(.burst), nodelay \(.nodelay)"' <<<"$LOGIN" 2>/dev/null))" \
    bash -c '[ "$(jq -r "(.rate != null) and (.burst != null) and .nodelay" <<<"$1" 2>/dev/null)" = true ]' _ "$LOGIN"
  check "login: all requests under the limit (1 + burst) pass, none is 429" \
    test "$(jq -r .under429 <<<"$LOGIN" 2>/dev/null)" = 0
  check "login: the first request over the limit is 429, per peer address despite a different X-Forwarded-For each" \
    bash -c '[ "$(jq -r "(.first429 != null) and .first429 >= .burst + 2 and .first429 <= .allowance" <<<"$1" 2>/dev/null)" = true ]' _ "$LOGIN"
  for path in $(jq -r '.variants // {} | keys[]' <<<"$LOGIN" 2>/dev/null); do
    check "login: $path hits the same zone (>= 15 of 20 concurrent answered 429)" \
      bash -c '[ "$(jq -r --arg p "$2" ".variants[\$p]" <<<"$1")" -ge 15 ]' _ "$LOGIN" "$path"
  done
  check "login: 5 other spellings of the login endpoints were probed" \
    test "$(jq -r '.variants // {} | length' <<<"$LOGIN" 2>/dev/null)" = 5
}
# Zone upload: 30 r/m with a burst of 40 per address (one whole model uploaded file by file, M2-4), shared by
# createModel and uploadModelFile; 60 requests at once exceed it whichever path they take.
R="$(flood 60 -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/models")"
echo "  upload: 60 POST /api/models -> $R answered 429"
check "model upload is rate-limited (429)" bash -c '[ "${1%%/*}" -gt 0 ]' _ "$R"
# Zone import (#356): the Moodle import has its own bucket (30 r/m, burst 5 per address), so the drained upload zone
# above does not refuse it. A fake token passes nginx's "no Authorization" 401 and is counted; the app answers 401.
R="$(flood 1 -X POST -H 'Authorization: Bearer eyJ0.eyJ1.smokeimport' "$BASE/api/chapters/imports/moodle")"
echo "  import: 1 POST /api/chapters/imports/moodle right after the upload flood -> $R answered 429"
check "Moodle import is not refused by the drained upload zone (#356)" test "$R" = "0/1"
R="$(flood 20 -X POST -H 'Authorization: Bearer eyJ0.eyJ1.smokeimport' "$BASE/api/chapters/imports/moodle")"
echo "  import: 20 POST /api/chapters/imports/moodle -> $R answered 429"
check "Moodle import is rate-limited in its own zone (429)" bash -c '[ "${1%%/*}" -gt 0 ]' _ "$R"
# Submission first, on a fresh submit zone; then wait until the general api zone (100 r/s, burst
# 500) has refilled, so a 429 for /api/attempts can only come from the submit zone.
R="$(flood 400 -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/attempts/smoke-attempt/submit")"
echo "  submit: 400 POST /api/attempts/{id}/submit (submitQuizAttempt) -> $R answered 429"
check "quiz submission is rate-limited (429)" bash -c '[ "${1%%/*}" -gt 0 ]' _ "$R"
sleep 6
R="$(flood 400 -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/attempts")"
echo "  submit: 400 POST /api/attempts (startQuizAttempt) -> $R answered 429"
check "quiz attempt start is rate-limited (429)" bash -c '[ "${1%%/*}" -gt 0 ]' _ "$R"
# Zone attempt-write (R52): answer saves are limited per token (5 r/s, burst 20), not per address. One token flooding
# is cut; a second token from the same address right after still passes (a class behind one NAT). The tokens are fake
# (the app answers 401), the zone counts before the app sees them. JWT-shaped, because the key is the signature part. Wait for the api zone to refill first.
sleep 6
R="$(flood 100 -X PUT -H 'Content-Type: application/json' -H 'Authorization: Bearer eyJ0.eyJ1.smokesig1x' -d '{}' "$BASE/api/attempts/smoke-attempt/answers/q1")"
echo "  attempt-write: 100 PUT answers with one token -> $R answered 429"
check "answer saves of one token are rate-limited (429)" bash -c '[ "${1%%/*}" -ge 50 ]' _ "$R"
# The same token with the scheme in another case is the same bucket (DEVCR-M3-5 MAJOR-1: the key is the token alone).
R="$(flood 15 -X PUT -H 'Content-Type: application/json' -H 'Authorization: bearer eyJ0.eyJ1.smokesig1x' -d '{}' "$BASE/api/attempts/smoke-attempt/answers/q1")"
echo "  attempt-write: 15 PUT answers, same token as 'bearer' -> $R answered 429"
check "the token in another case of 'Bearer' shares the bucket (429)" bash -c '[ "${1%%/*}" -ge 5 ]' _ "$R"
# The signature's last character respelled (2 spare bits, still a valid token for the app) is the same bucket (NIT-7).
R="$(flood 15 -X PUT -H 'Content-Type: application/json' -H 'Authorization: Bearer eyJ0.eyJ1.smokesig1y' -d '{}' "$BASE/api/attempts/smoke-attempt/answers/q1")"
echo "  attempt-write: 15 PUT answers, same token with another last signature character -> $R answered 429"
check "the signature's last character does not open a new bucket (429)" bash -c '[ "${1%%/*}" -ge 5 ]' _ "$R"
R="$(flood 15 -X PUT -H 'Content-Type: application/json' -H 'Authorization: Bearer eyJ0.eyJ1.smokesig2x' -d '{}' "$BASE/api/attempts/smoke-attempt/answers/q1")"
echo "  attempt-write: 15 PUT answers with another token, same address -> $R answered 429"
check "another token from the same address has its own bucket (no 429)" bash -c '[ "${1%%/*}" -eq 0 ]' _ "$R"
# RUM: 20 r/s, burst 100 per address. 400 beacons over one connection outrun it by far; the trailing slash and another
# letter case must land in the same zone (DEVCR-V4 r2-m3). Each case waits for the zone to refill first (100 / 20 r/s).
for path in /api/rum /api/rum/ /api/RUM; do
  sleep 6
  R="$(flood 400 -X POST -H 'Content-Type: application/json' -d '{}' "$BASE$path")"
  echo "  rum: 400 POST $path -> $R answered 429"
  check "RUM beacons to $path hit the RUM zone (burst 100 at 20 r/s: >= 200 of 400 answered 429)" \
    bash -c '[ "${1%%/*}" -ge 200 ]' _ "$R"
done
R="$(flood 20 "$BASE/api/health")"
echo "  control: 20 GET /api/health -> $R answered 429"
check "ordinary API traffic is not limited (0 of 20 answered 429)" test "$R" = "0/20"

# --------------------------------------------------------------------------------------------------
echo
if [ "$FAILED" -eq 0 ]; then echo "SMOKE OK"; else echo "SMOKE FAILED: $FAILED check(s)"; fi
exit "$FAILED"
