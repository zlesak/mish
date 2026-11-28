# shellcheck shell=bash
# Shared helpers of infra/backup/*.sh (W15, #93). Sourced, not run.
#
# Which stack: MISH_COMPOSE is the compose command, split on spaces. Default: the dev stack
#   docker compose -f infra/compose.yaml --env-file infra/.env
# Staging-like / VM: MISH_COMPOSE=infra/deploy/compose.sh (it adds staging.env and the deployed release).
# A test or a second stack: COMPOSE_PROJECT_NAME and ENV_FILE as for any compose command.
#
# Credentials are never on a host command line: every database command runs inside its container and reads the
# password from the container's own environment (MONGO_INITDB_ROOT_*, the postgres socket).

BACKUP_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA="$(cd "$BACKUP_LIB_DIR/.." && pwd)"
ENV_FILE="${ENV_FILE:-$INFRA/.env}"
read -r -a MISH_COMPOSE_CMD <<<"${MISH_COMPOSE:-docker compose -f $INFRA/compose.yaml --env-file $ENV_FILE}"
dc() { "${MISH_COMPOSE_CMD[@]}" "$@"; }

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

need() { for tool in "$@"; do command -v "$tool" >/dev/null || die "missing tool: $tool"; done; }

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

# mongo_dump / mongo_restore <args…>: the database tools as the root user (administration and backups only,
# T-B3-03), with the password in a --config file, never in argv (visible in the container's process list).
# mongodump reads that file from stdin; mongorestore needs stdin for the archive, so its file is a private temp
# file inside the container, removed on exit.
mongo_dump() {
  dc exec -T mongo sh -c 'printf "password: %s\n" "$MONGO_INITDB_ROOT_PASSWORD" |
    mongodump --config /dev/stdin -u "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin --quiet "$@"' _ "$@"
}
mongo_restore() {
  dc exec -T mongo sh -c 'umask 077; c="$(mktemp)"; trap "rm -f \"\$c\"" EXIT
    printf "password: %s\n" "$MONGO_INITDB_ROOT_PASSWORD" >"$c"
    mongorestore --config "$c" -u "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin "$@"' _ "$@"
}

# counts: one JSON line describing the data, used by backup (manifest), restore (comparison) and the CI test.
#   {"collections": {<name>: <documents>}, "gridfs": {<bucket>: {"files", "chunks", "sha256"}}, "realmUsers": <n>}
# sha256 is over every file of the bucket (ordered by _id) and its chunk data, so a restore that loses or mixes
# up file content is caught, not only one that loses documents. realmUsers is read from Keycloak's database, so it
# works while Keycloak itself is stopped.
counts() {
  local mongo users
  mongo="$(dc exec -T mongo sh -c 'mongosh --quiet --norc "mongodb://mongo:27017/$MONGO_DB?replicaSet=rs0" --eval "
    db.getSiblingDB(\"admin\").auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
    const crypto = require(\"crypto\");
    const names = db.getCollectionNames().filter((n) => !n.startsWith(\"system.\")).sort();
    const collections = {}, gridfs = {};
    for (const n of names) collections[n] = db.getCollection(n).countDocuments();
    for (const n of names.filter((n) => n.endsWith(\".files\"))) {
      const bucket = n.slice(0, -\".files\".length), hash = crypto.createHash(\"sha256\");
      for (const f of db.getCollection(n).find().sort({ _id: 1 }).toArray()) {
        hash.update(String(f._id) + \":\" + f.length + \":\" + f.filename + \";\");
        for (const c of db.getCollection(bucket + \".chunks\").find({ files_id: f._id }).sort({ n: 1 }).toArray())
          hash.update(Buffer.from(c.data.buffer));
      }
      gridfs[bucket] = { files: collections[n], chunks: collections[bucket + \".chunks\"] ?? 0, sha256: hash.digest(\"hex\") };
    }
    print(JSON.stringify({ collections, gridfs }));"')" || return 1
  users="$(dc exec -T keycloak-db psql -U keycloak -d keycloak -tAc \
    "select count(*) from user_entity u join realm r on r.id = u.realm_id where r.name = 'mish'")" || return 1
  jq -c --argjson users "$(tr -d '[:space:]' <<<"$users")" '. + {realmUsers: $users}' <<<"$(tail -1 <<<"$mongo")"
}
