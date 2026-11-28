#!/usr/bin/env bash
# Encrypted backup of a running MISH stack (W15, #93). Runbook: docs/runbooks/backup-restore.md.
#
#   AGE_RECIPIENTS_FILE=/etc/mish/backup-recipients.txt infra/backup/backup.sh [<output dir>]
#
# Writes <output dir>/mish-backup-<UTC time>/ (default output dir: ./backups) with
#   mongo.archive.gz.age      mongodump --oplog --archive --gzip of the whole replica set: every database incl. the
#                             GridFS buckets, consistent to one point in time (the oplog captured during the dump)
#   keycloak-db.pgdump.age    pg_dump -Fc of Keycloak's PostgreSQL (users, credentials, sessions, realm config)
#   realm-mish.json.age       kc.sh export of realm mish with its users: readable fallback, not used by restore.sh
#   manifest.json.age         time, image versions and the counts of what was dumped (infra/backup/lib.sh counts)
#   SHA256SUMS                checksums of the four encrypted files (restore.sh checks them first)
#
# Everything is encrypted with age to the public keys in AGE_RECIPIENTS_FILE while it streams out of the
# container: no plaintext dump ever touches the host's disk. The private key is not needed (nor should be present)
# where backups are made; it is needed only to restore. The directory appears under its final name only when every
# part is complete (written as .partial, renamed at the end), so a half-written backup never looks valid.
#
# Mongo and Keycloak's database are dumped one after the other, so the two are not consistent with each other to
# the second: a user created in Keycloak during the backup may be missing in the Keycloak part. Each part is
# consistent in itself.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

need age jq
RECIPIENTS="${AGE_RECIPIENTS_FILE:?set AGE_RECIPIENTS_FILE to a file with the age public keys (age1…) to encrypt to}"
[ -s "$RECIPIENTS" ] || die "AGE_RECIPIENTS_FILE $RECIPIENTS is empty or missing"
grep -q 'AGE-SECRET-KEY' "$RECIPIENTS" && die "AGE_RECIPIENTS_FILE contains a private key; give it only the public keys"

OUT_ROOT="${1:-./backups}"
NAME="mish-backup-$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$OUT_ROOT"
PARTIAL="$OUT_ROOT/$NAME.partial"
mkdir "$PARTIAL"
trap 'rm -rf "$PARTIAL"' EXIT
encrypt() { age -R "$RECIPIENTS" -o "$PARTIAL/$1"; }

for service in mongo keycloak-db keycloak; do
  [ -n "$(dc ps -q --status running "$service")" ] || die "service $service is not running"
done

started=$SECONDS
log "mongodump --oplog (all databases, GridFS included)"
mongo_dump --oplog --archive --gzip | encrypt mongo.archive.gz.age

log "pg_dump keycloak"
dc exec -T keycloak-db pg_dump -U keycloak -d keycloak -Fc | encrypt keycloak-db.pgdump.age

# A second Keycloak process in the same container runs the export against the same database; it needs its own
# management port (the server holds 9000). Its output goes to a private temp file inside the container that is
# streamed out and removed in the same command.
log "kc.sh export realm mish"
dc exec -T keycloak bash -c 'set -o pipefail; umask 077; f="$(mktemp -d)/realm-mish.json"; trap "rm -rf \"${f%/*}\"" EXIT
  /opt/keycloak/bin/kc.sh export --realm mish --users same_file --file "$f" --http-management-port 9001 >"${f%/*}/log" 2>&1 \
    || { tail -20 "${f%/*}/log" >&2; exit 1; }
  cat "$f"' | encrypt realm-mish.json.age

log "counts and manifest"
COUNTS="$(counts)"
jq -n --arg created "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg name "$NAME" --argjson counts "$COUNTS" \
  --arg mongo "$(dc exec -T mongo mongod --version | sed -n 's/^db version v//p')" \
  --arg postgres "$(dc exec -T keycloak-db postgres --version)" \
  --arg keycloak "$(dc exec -T keycloak /opt/keycloak/bin/kc.sh --version 2>/dev/null | sed -n 's/^Keycloak //p')" \
  '{name: $name, created: $created, versions: {mongo: $mongo, postgres: $postgres, keycloak: $keycloak},
    counts: $counts, note: "counts measured right after the dump; writes during the backup may make them differ"}' |
  encrypt manifest.json.age

(cd "$PARTIAL" && sha256 ./*.age >SHA256SUMS)
mv "$PARTIAL" "$OUT_ROOT/$NAME"
trap - EXIT
log "backup $OUT_ROOT/$NAME complete in $((SECONDS - started)) s ($(du -sh "$OUT_ROOT/$NAME" | cut -f1)): $COUNTS"
echo "$OUT_ROOT/$NAME"
