#!/usr/bin/env bash
# Gives every k6 student (create-users.sh) a year of synthetic learning history in `analytics_statements` of a TEST
# stack (AN-10), so learning.js measures GET /api/analytics/me/data over a realistic volume per learner.
#
#   perf/k6/seed-learning-volume.sh [compose project] [statements per learner]     e.g. mishv1-e2e 3000
#                                   (project default: COMPOSE_PROJECT_NAME, else mishv1-e2e)
#   ENV_FILE=e2e/.stack/stack.env   the stack's env file (ANALYTICS_LEARNER_KEY, KEYCLOAK_ADMIN_PASSWORD); default
#                                   $STATE_DIR/stack.env as in e2e/scripts/stack.sh (STATE_DIR default e2e/.stack, a
#                                   relative path from the repository root), so a second slot uses its own key
#   BASE_URL=https://localhost:9543
#
# Refuses a realm without the test client `mish-e2e` (as create-users.sh). Idempotent: the statements have fixed ids per
# student and index and are upserted. They expire by the raw retention like any other record (TTL on `ts`). The learner
# key is read from the env file by the generator and never printed.
set -euo pipefail
PROJECT="${1:-${COMPOSE_PROJECT_NAME:-mishv1-e2e}}"
PER_LEARNER="${2:-3000}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# The same rule as e2e/scripts/stack.sh (tested there, e2e/lib/stack-sh.test.ts) and e2e/lib/stack-env.ts.
STATE_DIR="${STATE_DIR:-e2e/.stack}"
case "$STATE_DIR" in /*) ;; *) STATE_DIR="$ROOT/$STATE_DIR" ;; esac
ENV_FILE="${ENV_FILE:-$STATE_DIR/stack.env}"
case "$ENV_FILE" in /*) ;; *) ENV_FILE="$ROOT/$ENV_FILE" ;; esac
BASE_URL="${BASE_URL:-https://localhost:9543}"
KC="$PROJECT-keycloak-1"
MONGO="$PROJECT-mongo-1"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

admin_password="$(grep -E '^KEYCLOAK_ADMIN_PASSWORD=' "$ENV_FILE" | tail -1 | cut -d= -f2-)"
KCADM=(docker exec -i "$KC" /opt/keycloak/bin/kcadm.sh)
CONFIG=(--config /tmp/kcadm-k6.config)
"${KCADM[@]}" config credentials "${CONFIG[@]}" --server http://localhost:8080/auth --realm master \
  --user "${KEYCLOAK_ADMIN_USER:-admin}" --password "$admin_password" >/dev/null
if [ -z "$("${KCADM[@]}" get clients "${CONFIG[@]}" -r mish -q clientId=mish-e2e --fields clientId --format csv --noquotes)" ]; then
  echo "realm mish of $KC has no client mish-e2e: this is not a test-realm stack, refusing" >&2
  exit 1
fi
"${KCADM[@]}" get users "${CONFIG[@]}" -r mish -q username=k6-student- -l 2000 --fields id --format csv --noquotes \
  >"$work/subs.txt"
echo "k6 students found: $(wc -l <"$work/subs.txt" | tr -d ' ')"

# The objects: the chapter learning.js picks (CHAPTER_ID, or the first published one with 2+ subchapters and a main
# model), read as k6-student-001.
token="$(curl -skf -d grant_type=password -d client_id=mish-e2e -d username=k6-student-001 \
  -d "password=${K6_PASSWORD:-password}" "$BASE_URL/auth/realms/mish/protocol/openid-connect/token" |
  node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).access_token')"
get() { curl -skf -H "Authorization: Bearer $token" "$BASE_URL$1"; }
subchapters='(c) => c.content.blocks.filter((b) => b.type === "header" && b.data.level === 1).map((b) => b.id)'
if [ -n "${CHAPTER_ID:-}" ]; then ids="$CHAPTER_ID"; else
  ids="$(get '/api/chapters?size=50' | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).elements
    .filter((c) => c.state === "published" && c.mainModelId).map((c) => c.id).join(" ")')"
fi
for id in $ids; do
  get "/api/chapters/$id" >"$work/chapter.json"
  if [ "$(node -pe "const c = JSON.parse(require('fs').readFileSync('$work/chapter.json', 'utf8')); ($subchapters)(c).length >= 2 && !!c.mainModelId")" = true ]; then
    break
  fi
  rm "$work/chapter.json"
done
[ -f "$work/chapter.json" ] || { echo "no published chapter with 2 subchapters and a model (SEED=1?)" >&2; exit 1; }
model_id="$(node -pe 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).mainModelId' "$work/chapter.json")"
get "/api/models/$model_id" >"$work/model.json"
release="$(curl -skf "$BASE_URL/release.json" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')"
node -e "
  const fs = require('fs');
  const [chapterFile, modelFile, release, out] = process.argv.slice(1);
  const chapter = JSON.parse(fs.readFileSync(chapterFile, 'utf8'));
  const model = JSON.parse(fs.readFileSync(modelFile, 'utf8'));
  const subchapterIds = ($subchapters)(chapter);
  fs.writeFileSync(out, JSON.stringify({ chapterId: chapter.id, subchapterIds, modelId: model.id, modelVersion: model.version, release }));
" "$work/chapter.json" "$work/model.json" "$release" "$work/content.json"

started=$SECONDS
node "$HERE/learning-volume.ts" --subs "$work/subs.txt" --key-env "$ENV_FILE" --content "$work/content.json" \
  --per-learner "$PER_LEARNER" |
  docker exec -i "$MONGO" sh -c 'mongoimport --quiet --mode=upsert --numInsertionWorkers=4 \
    --uri "mongodb://$MONGO_APP_USER:$MONGO_APP_PASSWORD@localhost:27017/$MONGO_DB?authSource=$MONGO_DB&directConnection=true" \
    --collection analytics_statements'
echo "learning volume: $PER_LEARNER statements per k6 student in $((SECONDS - started)) s"
