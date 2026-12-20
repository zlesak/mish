#!/usr/bin/env bash
# Imports the docs personas (scripts/seed/docs-data.ts: teachers, an admin and a class of students, #488) into the
# test realm `mish` of the DOCS stack's Keycloak, in one Keycloak partial import (kcadm.sh), as perf/k6/create-users.sh
# does for the k6 students. Run it before `seed.ts --dataset docs`; runbook docs/runbooks/guide-screenshots.md.
#
#   scripts/seed/docs-personas.sh <keycloak container>        e.g. mishv1-e2e2-keycloak-1
#   KEYCLOAK_ADMIN_PASSWORD=...   the master admin of the stack (the stack's env file: KEYCLOAK_ADMIN_PASSWORD)
#   DOCS_PASSWORD=...             the personas' password (at least 8 characters); never written to a file
#
# Refuses to run unless the realm has the test client `mish-e2e` (only the test realm of a staging-like or dev stack
# has it, never production) and is idempotent (existing users are skipped, their password stays).
set -euo pipefail
CONTAINER="${1:?usage: docs-personas.sh <keycloak container>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${KEYCLOAK_ADMIN_PASSWORD:?set KEYCLOAK_ADMIN_PASSWORD (the env file of the docs stack)}"
: "${DOCS_PASSWORD:?set DOCS_PASSWORD (the docs personas password)}"
KCADM=(docker exec -i "$CONTAINER" /opt/keycloak/bin/kcadm.sh)
CONFIG=(--config /tmp/kcadm-docs.config)

"${KCADM[@]}" config credentials "${CONFIG[@]}" --server http://localhost:8080/auth --realm master \
  --user "${KEYCLOAK_ADMIN_USER:-admin}" --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null
if [ -z "$("${KCADM[@]}" get clients "${CONFIG[@]}" -r mish -q clientId=mish-e2e --fields clientId --format csv --noquotes)" ]; then
  echo "realm mish of $CONTAINER has no client mish-e2e: this is not a test-realm stack, refusing" >&2
  exit 1
fi
node "$HERE/docs-personas.ts" | "${KCADM[@]}" create partialImport "${CONFIG[@]}" -r mish \
  -s ifResourceExists=SKIP -f - >/dev/null
echo "docs personas: imported into realm mish of $CONTAINER (existing ones skipped)"
