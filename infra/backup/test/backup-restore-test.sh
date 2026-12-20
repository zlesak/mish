#!/usr/bin/env bash
# Backup → restore test (W15, #93; .github/workflows/backup-restore.yml runs it in CI, it runs the same locally).
#
#   infra/backup/test/backup-restore-test.sh
#
# On its own compose project (mishv1-backup-test, no published ports needed) with throwaway credentials and a
# throwaway age key pair generated here (no key is ever in the repository):
#   1. seed: documents in three module collections, GridFS files in two buckets (one spanning several chunks),
#      realm users with passwords;
#   2. backup.sh; every part is age-encrypted (header), the wrong key cannot open it;
#   3. compose down -v (every volume gone), then the Mongo and Keycloak DB passwords are rotated in the env file;
#   4. restore.sh into the clean stack; the documents, GridFS files (count, chunks, content hash) and realm users
#      match what was seeded, a seeded user signs in with the seeded password, the app user with the rotated one;
#   5. restore.sh refuses a stack that already has data; restore.sh --module brings back exactly the backup's state
#      of one module (a changed document, an added one, deleted GridFS files) and leaves the other modules alone;
#   6. with only Mongo's volume removed, a full restore is refused (Keycloak's database still has data).
# Needs: docker compose, age, jq. Exit code = number of failed checks; the stack is removed (down -v) in any case.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP="$(cd "$HERE/.." && pwd)"
INFRA="$(cd "$BACKUP/.." && pwd)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-mishv1-backup-test}"

TMP="$(mktemp -d)"
# Throwaway, low-entropy values for a stack that lives for a few minutes. Ports are set but never published:
# only mongo, keycloak-db and keycloak are started.
export ENV_FILE="$TMP/test.env"
cat >"$ENV_FILE" <<'EOF'
EXTERNAL_BASE_URL=https://localhost:9843
EXTERNAL_HOSTNAME=localhost
HTTP_PORT=9880
HTTPS_PORT=9843
MONGO_ROOT_USER=root
MONGO_ROOT_PASSWORD=backup-test-root
MONGO_DB=mish
MONGO_APP_USER=mish
MONGO_APP_PASSWORD=backup-test-app
KEYCLOAK_COMMAND=start-dev --import-realm
KEYCLOAK_ADMIN_USER=admin
KEYCLOAK_ADMIN_PASSWORD=backup-test-admin
KEYCLOAK_DB_PASSWORD=backup-test-kcdb
EOF
export MISH_COMPOSE="docker compose -f $INFRA/compose.yaml --env-file $ENV_FILE"
. "$BACKUP/lib.sh"

FAILED=0
check() { local d="$1"; shift; if "$@"; then printf '  ok    %s\n' "$d"; else printf '  FAIL  %s\n' "$d"; FAILED=$((FAILED + 1)); fi; }
# same <a> <b>: equal and not empty (an empty answer means a command failed, never a match).
same() { [ -n "$1" ] && [ "$1" != null ] && [ "$1" = "$2" ]; }
# fatal <description>: a step the rest depends on failed; stop instead of reporting follow-up noise.
fatal() { printf '  FAIL  %s (stopping)\n' "$1"; echo "BACKUP-RESTORE FAILED"; exit 1; }
cleanup() { dc down -v --remove-orphans >/dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
started=$SECONDS

age-keygen -o "$TMP/key.txt" 2>/dev/null
age-keygen -y "$TMP/key.txt" >"$TMP/recipients.txt"
age-keygen -o "$TMP/other-key.txt" 2>/dev/null
export AGE_RECIPIENTS_FILE="$TMP/recipients.txt" AGE_IDENTITY_FILE="$TMP/key.txt"

echo "== stack $COMPOSE_PROJECT_NAME: mongo, keycloak-db, keycloak"
dc down -v --remove-orphans >/dev/null 2>&1
dc up -d --wait mongo keycloak-db keycloak >/dev/null 2>&1 || { echo "stack did not start"; dc ps; exit 1; }

kc() { dc exec -T keycloak /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
kc_login_admin() {
  dc exec -T keycloak sh -c '/opt/keycloak/bin/kcadm.sh config credentials --config /tmp/kcadm.config \
    --server http://localhost:8080/auth --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" \
    --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"' >/dev/null 2>&1
}
# user_login: backup-user-1 gets a token with its password (password grant of the realm's admin-cli client).
user_login() {
  dc exec -T keycloak /opt/keycloak/bin/kcadm.sh config credentials --config /tmp/user.config \
    --server http://localhost:8080/auth --realm mish --user backup-user-1 --password backup-user-pass >/dev/null 2>&1
}
realm_users() { kc get users/count -r mish 2>/dev/null | tr -d '[:space:]'; }
# as_app <javascript>: mongosh as the application user, like the app writes.
as_app() {
  dc exec -T mongo sh -c 'mongosh --quiet --norc "mongodb://mongo:27017/$MONGO_DB?replicaSet=rs0" \
    -u "$MONGO_APP_USER" -p "$MONGO_APP_PASSWORD" --authenticationDatabase "$MONGO_DB" --eval "$1"' _ "$1"
}
# gridfs_put <bucket> <name> <bytes>: random content, as the application user.
gridfs_put() {
  dc exec -T mongo sh -c 'head -c "$3" /dev/urandom >/tmp/seed.bin && printf "password: %s\n" "$MONGO_APP_PASSWORD" |
    mongofiles --quiet --config /dev/stdin -u "$MONGO_APP_USER" --authenticationDatabase "$MONGO_DB" -d "$MONGO_DB" \
    --prefix "$1" put_id "$2" "{\"\$oid\":\"$(od -An -tx1 -N12 /dev/urandom | tr -d " \n")\"}" --local /tmp/seed.bin >/dev/null
    rc=$?; rm -f /tmp/seed.bin; exit $rc' _ "$@" || echo "gridfs_put $* failed" >&2
}

echo "== seed"
as_app '
  db.models_models.insertMany(Array.from({ length: 25 }, (_, i) => ({ name: "model " + i, marker: "w15-seed" })));
  db.chapters_chapters.insertMany(Array.from({ length: 40 }, (_, i) => ({ title: "chapter " + i })));
  db.operations.insertMany(Array.from({ length: 3 }, (_, i) => ({ state: "DONE", n: i })));' >/dev/null
gridfs_put models big.glb 700000     # 3 chunks of 255 KiB
gridfs_put models small.glb 1000
gridfs_put models tiny.glb 10
gridfs_put chapters picture.png 300000
kc_login_admin
for i in 1 2 3 4 5; do
  kc create users -r mish -s "username=backup-user-$i" -s enabled=true -s "email=backup-user-$i@example.test" -s emailVerified=true -s firstName=Backup -s "lastName=User $i" >/dev/null 2>&1
done
kc set-password -r mish --username backup-user-1 --new-password backup-user-pass >/dev/null 2>&1
check "the seeded user signs in before the backup" user_login
SEEDED="$(counts)"
SEEDED_USERS="$(realm_users)"
echo "  seeded: $SEEDED"
echo "  realm users (Keycloak API): $SEEDED_USERS"
check "seed is in place (3 module collections, 2 GridFS buckets, 4 files, realm users)" bash -c \
  '[ "$(jq -c "[.collections.models_models, .collections.chapters_chapters, .collections.operations, .gridfs.models.files, .gridfs.models.chunks, .gridfs.chapters.files]" <<<"$1")" = "[25,40,3,3,5,1]" ] && [ "$2" -ge 5 ] && [ "$(jq .realmUsers <<<"$1")" = "$2" ]' \
  _ "$SEEDED" "$SEEDED_USERS"

echo "== backup"
OUT="$(mktemp -d "$TMP/out.XXXX")"
DIR="$("$BACKUP/backup.sh" "$OUT")" && [ -d "$DIR" ] || fatal "backup.sh"
check "backup.sh succeeded ($DIR)" true
ls -la "$DIR" 2>/dev/null | sed 's/^/  /'
for part in mongo.archive.gz.age keycloak-db.pgdump.age realm-mish.json.age manifest.json.age; do
  check "$part is age-encrypted" bash -c '[ "$(head -c 21 "$1")" = "age-encryption.org/v1" ]' _ "$DIR/$part"
done
check "no .partial directory is left behind" bash -c '! ls "$1" | grep -q partial' _ "$OUT"
check "the wrong key cannot decrypt the backup" bash -c '! age -d -i "$1" "$2" >/dev/null 2>&1' _ "$TMP/other-key.txt" "$DIR/manifest.json.age"
check "the manifest records what was dumped" \
  same "$(age -d -i "$TMP/key.txt" "$DIR/manifest.json.age" | jq -c .counts)" "$SEEDED"
check "the realm export holds the realm's users ($SEEDED_USERS)" \
  test "$(age -d -i "$TMP/key.txt" "$DIR/realm-mish.json.age" | jq '.users | length')" = "$SEEDED_USERS"
# damage_byte <file> <offset>: inverts every bit of one byte, so the file always changes. Writing a fixed byte left
# the file as it was when the ciphertext already held that byte there (1 backup in 256, #506).
damage_byte() {
  local b; b="$(od -An -tu1 -j "$2" -N1 "$1" | tr -d '[:space:]')"
  printf %b "\\0$(printf %03o $((b ^ 255)))" | dd of="$1" bs=1 seek="$2" conv=notrunc 2>/dev/null
}
# The refusal checks run restore.sh with a compose command that only records its calls: "before anything is touched"
# means no compose command at all, and the expected reason must be the one given (the running stack with data would
# refuse a restore anyway, for another reason).
printf '#!/bin/sh\necho "$*" >>"$SPY_LOG"\nexit 1\n' >"$TMP/compose-spy"; chmod +x "$TMP/compose-spy"
check "the compose spy records its calls" bash -c 'SPY_LOG="$1/spy-probe" "$1/compose-spy" up; grep -qx up "$1/spy-probe"' _ "$TMP"
# refused <age identity> <expected message> <restore.sh args…>: fails, says why, and ran no compose command.
refused() {
  local identity="$1" expect="$2" out rc; shift 2
  rm -f "$TMP/compose-calls"
  out="$(AGE_IDENTITY_FILE="$identity" SPY_LOG="$TMP/compose-calls" MISH_COMPOSE="$TMP/compose-spy" \
    "$BACKUP/restore.sh" "$@" 2>&1)"; rc=$?
  [ "$rc" -ne 0 ] && grep -q "$expect" <<<"$out" && [ ! -e "$TMP/compose-calls" ] && return 0
  printf '        rc=%s, compose calls: %s, output: %s\n' "$rc" "$(cat "$TMP/compose-calls" 2>/dev/null | tr '\n' ';')" "$(tail -1 <<<"$out")"
  return 1
}
DAMAGED="$TMP/damaged"; cp -R "$DIR" "$DAMAGED"
damage_byte "$DAMAGED/keycloak-db.pgdump.age" 4000
check "the damaged copy differs from the backup" bash -c '! cmp -s "$1" "$2"' _ "$DIR/keycloak-db.pgdump.age" "$DAMAGED/keycloak-db.pgdump.age"
check "a damaged backup is refused before anything is touched (SHA256SUMS)" \
  refused "$TMP/key.txt" "checksums .* do not match" "$DAMAGED"
check "a restore with the wrong key stops before touching anything" \
  refused "$TMP/other-key.txt" "cannot decrypt .* (wrong key?)" "$DIR"

echo "== compose down -v"
dc down -v >/dev/null 2>&1
check "every volume of the stack is gone" \
  test -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")"
# The new stack has rotated database passwords (DEVCR-V5 m1): a restore must keep the target's own Mongo users (made
# by its init from the env file), not bring back the backup's. Keycloak's admin lives in Keycloak's database, so it
# comes from the backup; its password stays as it was.
sed -i.bak -e 's/^MONGO_ROOT_PASSWORD=.*/MONGO_ROOT_PASSWORD=rotated-test-root/' \
  -e 's/^MONGO_APP_PASSWORD=.*/MONGO_APP_PASSWORD=rotated-test-app/' \
  -e 's/^KEYCLOAK_DB_PASSWORD=.*/KEYCLOAK_DB_PASSWORD=rotated-test-kcdb/' "$ENV_FILE"

echo "== restore into the clean stack"
"$BACKUP/restore.sh" "$DIR" || fatal "restore.sh"
check "restore.sh succeeded" true
kc_login_admin
RESTORED="$(counts)"
RESTORED_USERS="$(realm_users)"
echo "  restored: $RESTORED"
echo "  realm users (Keycloak API): $RESTORED_USERS"
check "documents of every collection match" \
  same "$(jq -c .collections <<<"$RESTORED")" "$(jq -c .collections <<<"$SEEDED")"
check "GridFS files, chunks and content match" same "$(jq -c .gridfs <<<"$RESTORED")" "$(jq -c .gridfs <<<"$SEEDED")"
check "realm users match ($SEEDED_USERS)" same "$RESTORED_USERS" "$SEEDED_USERS"
check "a restored user signs in with the password set before the backup" user_login
check "the application user works after the restore with the rotated password" \
  test "$(as_app 'print(db.models_models.countDocuments({ marker: "w15-seed" }))' | tail -1)" = 25
check "the backup-time application password does not work any more (the target's users were kept)" bash -c \
  '! "$@" >/dev/null 2>&1' _ dc exec -T mongo mongosh --quiet --norc "mongodb://mongo:27017/mish?replicaSet=rs0" \
  -u mish -p backup-test-app --authenticationDatabase mish --eval 'db.runCommand({ ping: 1 })'

echo "== restore guards and module restore"
check "a full restore into a stack with data is refused" bash -c '! "$1" "$2" >/dev/null 2>&1' _ "$BACKUP/restore.sh" "$DIR"
# Damage the module three ways (DEVCR-V5 m2): a changed document, an extra document and lost GridFS files. Only a
# restore that replaces the module's collections (--drop) brings back exactly the backup's state.
as_app 'db.models_models.updateOne({ name: "model 0" }, { $set: { name: "changed after the backup" } });
  db.models_models.insertOne({ name: "added after the backup" });
  db.models.files.deleteMany({}); db.models.chunks.deleteMany({});
  db.chapters_chapters.insertOne({ title: "written after the backup" });' >/dev/null
"$BACKUP/restore.sh" --module models "$DIR" >/dev/null || fatal "restore.sh --module models"
check "restore.sh --module models succeeded" true
MODULE="$(counts)"
echo "  after module restore: $MODULE"
check "module models: documents and GridFS bucket are back" bash -c \
  '[ "$(jq -c "[.collections.models_models, .gridfs.models]" <<<"$1")" = "$(jq -c "[.collections.models_models, .gridfs.models]" <<<"$2")" ]' \
  _ "$MODULE" "$SEEDED"
check "module models: the changed document is back as it was, the added one is gone" test \
  "$(as_app 'print(db.models_models.countDocuments({ name: "model 0" }) + "/" + db.models_models.countDocuments({ name: /after the backup/ }))' | tail -1)" = 1/0
check "module restore leaves other modules alone (chapters keeps its newer document)" \
  test "$(jq .collections.chapters_chapters <<<"$MODULE")" = 41
check "module names are validated" bash -c '! "$1" --module "x.*" "$2" >/dev/null 2>&1' _ "$BACKUP/restore.sh" "$DIR"

# DEVCR-V5 M1: a full restore needs BOTH databases empty. Here only Mongo's volume is removed, as an operator might
# after reading half the runbook; Keycloak's database still holds the realm, so the restore must refuse.
echo "== full restore with only Mongo emptied"
dc stop >/dev/null 2>&1; dc rm -f mongo >/dev/null 2>&1
docker volume rm "${COMPOSE_PROJECT_NAME}_mongo-data" >/dev/null
OUT_FULL="$("$BACKUP/restore.sh" "$DIR" 2>&1)"; RC=$?
echo "$OUT_FULL" | tail -1 | sed 's/^/  restore.sh said: /'
check "a full restore into a stack whose Keycloak database has data is refused" \
  bash -c '[ "$1" -ne 0 ] && grep -q "keycloak-db" <<<"$2"' _ "$RC" "$OUT_FULL"

echo
echo "duration: $((SECONDS - started)) s"
if [ "$FAILED" -eq 0 ]; then echo "BACKUP-RESTORE OK"; else echo "BACKUP-RESTORE FAILED: $FAILED check(s)"; fi
exit "$FAILED"
