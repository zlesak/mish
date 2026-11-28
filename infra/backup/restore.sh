#!/usr/bin/env bash
# Restore a backup made by infra/backup/backup.sh (W15, #93). Runbook: docs/runbooks/backup-restore.md.
#
#   AGE_IDENTITY_FILE=<private key> infra/backup/restore.sh <backup dir>
#     Full restore into EMPTY databases (the volumes mongo-data and keycloak-db-data removed, or a new project):
#     Mongo with oplog replay to the backup's point in time, then Keycloak's database. Starts mongo and keycloak-db,
#     stops keycloak and app while it works, starts keycloak again at the end; then the dev stack needs `up -d
#     --wait`, staging and the VM `infra/deploy/deploy.sh <version>`. It refuses a target whose Mongo or Keycloak
#     database holds data: mongorestore cannot replay the oplog together with --drop of the users or a namespace
#     filter, so the only safe target is an empty one. The target keeps its own Mongo users (made by its init from
#     its env file), so rotated passwords stay valid; Keycloak's admin and users come from the backup.
#
#   AGE_IDENTITY_FILE=<private key> infra/backup/restore.sh --module <module> <backup dir>
#     Restore only one module's collections (AR-02: `<module>_*` and the GridFS bucket `<module>.*`) into a running
#     stack, replacing them (--drop); everything else stays untouched. No oplog replay: each collection is as it was
#     when the dump read it. Stop the app (or the module) first so nothing writes in between.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODULE=""
if [ "${1:-}" = --module ]; then
  MODULE="${2:?usage: restore.sh --module <module> <backup dir>}"
  shift 2
  [[ "$MODULE" =~ ^[a-z][a-z0-9]*$ ]] || die "module name must be lowercase letters and digits: $MODULE"
fi
DIR="${1:?usage: restore.sh [--module <module>] <backup dir>}"
IDENTITY="${AGE_IDENTITY_FILE:?set AGE_IDENTITY_FILE to the age private key file of the backup}"
need age jq
[ -d "$DIR" ] || die "no backup directory $DIR"

decrypt() { age -d -i "$IDENTITY" "$DIR/$1"; }

log "checking $DIR"
(cd "$DIR" && sha256 -c SHA256SUMS >/dev/null) || die "checksums of $DIR do not match SHA256SUMS: the backup is damaged"
for part in mongo.archive.gz.age keycloak-db.pgdump.age realm-mish.json.age manifest.json.age; do
  grep -Eq " (\./)?$part\$" "$DIR/SHA256SUMS" || die "$part is missing from SHA256SUMS"
done
# Decrypting the small manifest first proves the key before anything is stopped or written.
MANIFEST="$(decrypt manifest.json.age)" || die "cannot decrypt $DIR with AGE_IDENTITY_FILE (wrong key?)"
log "backup $(jq -r '.name + " from " + .created' <<<"$MANIFEST"), versions $(jq -c .versions <<<"$MANIFEST")"

dc up -d --wait mongo keycloak-db >/dev/null 2>&1 || die "mongo and keycloak-db did not start"

if [ -n "$MODULE" ]; then
  DB="$(dc exec -T mongo sh -c 'printf %s "$MONGO_DB"')"
  log "restoring module $MODULE: $DB.${MODULE}_* and GridFS bucket $DB.$MODULE.* (--drop, no oplog replay)"
  decrypt mongo.archive.gz.age | mongo_restore --archive --gzip --drop --quiet \
    --nsInclude "$DB.${MODULE}_*" --nsInclude "$DB.$MODULE.*"
  log "module $MODULE restored: $(counts | jq -c --arg m "$MODULE" '{collections: (.collections | with_entries(select(.key | startswith($m + "_") or startswith($m + ".")))), gridfs: (.gridfs | with_entries(select(.key == $m)))}')"
  exit 0
fi

# A clean target: no database besides the system ones has a collection.
EXISTING="$(dc exec -T mongo sh -c 'mongosh --quiet --norc "mongodb://mongo:27017/admin?replicaSet=rs0" --eval "
  db.auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
  const found = [];
  for (const d of db.adminCommand({ listDatabases: 1, nameOnly: true }).databases)
    if (![\"admin\", \"config\", \"local\"].includes(d.name))
      for (const c of db.getSiblingDB(d.name).getCollectionNames()) found.push(d.name + \".\" + c);
  print(found.join(\" \"));"' | tail -1)"
[ -z "$EXISTING" ] || die "the target's mongo already has data ($EXISTING). A full restore goes into empty \
databases: remove the volumes mongo-data and keycloak-db-data (runbook), then run this again."
# Keycloak's database must be empty too (DEVCR-V5 M1): pg_restore --clean would replace a realm silently, and a
# half-cleared stack (Mongo emptied, Keycloak not) is a sign the procedure went wrong.
KC_TABLES="$(dc exec -T keycloak-db psql -U keycloak -d keycloak -tAc \
  "select count(*) from information_schema.tables where table_schema = 'public'" | tr -d '[:space:]')"
[ "$KC_TABLES" = 0 ] || die "the target's keycloak-db already has data ($KC_TABLES tables). A full restore goes into \
empty databases: remove the volumes mongo-data and keycloak-db-data (runbook), then run this again."

started=$SECONDS
log "stopping keycloak and app while their databases are replaced"
dc stop keycloak app >/dev/null 2>&1 || true

log "mongorestore --oplogReplay"
decrypt mongo.archive.gz.age | mongo_restore --archive --gzip --oplogReplay --quiet

log "pg_restore keycloak"
decrypt keycloak-db.pgdump.age |
  dc exec -T keycloak-db pg_restore -U keycloak -d keycloak --clean --if-exists --no-owner --single-transaction

log "starting keycloak"
dc up -d --wait keycloak >/dev/null 2>&1 || die "keycloak did not start on the restored database"

AFTER="$(counts)"
BEFORE="$(jq -c .counts <<<"$MANIFEST")"
log "restored in $((SECONDS - started)) s: $AFTER"
if [ "$AFTER" = "$BEFORE" ]; then
  log "counts match the manifest"
else
  # Not an error: the manifest's counts were taken right after the dump, and writes during the backup land in the
  # oplog (restored) or after it (not restored). Compare by hand when the backup was made on a live system.
  log "WARNING: counts differ from the manifest: $BEFORE"
fi
# What the backup does not hold: the frontend release (volume releases), the TLS certificate (gateway-certs) and the
# env file with the secrets. They stay as they were on this stack; a stack that lost them needs a deploy.
log "next (runbook): dev stack: docker compose … up -d --wait; staging-like or VM: infra/deploy/deploy.sh <version> \
(installs the release again and verifies). Not in the backup: releases volume, TLS certificate, env file."
