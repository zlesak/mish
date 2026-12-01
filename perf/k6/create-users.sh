#!/usr/bin/env bash
# Creates the 300 test-realm students of the k6 load test (M3-11) in the Keycloak of a STAGING-LIKE stack, in one call:
# a Keycloak partial import (kcadm.sh) of the users that perf/k6/users.ts generates. Names are low-entropy
# (`k6-student-001` .. `-300`) and exist only in the test realm; nothing is written to the repository.
#
#   perf/k6/create-users.sh <keycloak container> [count]       e.g. mishv1-e2e-keycloak-1 300
#   KEYCLOAK_ADMIN_PASSWORD=...   the master admin of the stack (infra/staging.env: KEYCLOAK_ADMIN_PASSWORD)
#   K6_PASSWORD=password          the students' password (default as the test realm's users)
#
# Refuses to run unless the realm has the test client `mish-e2e` (it exists only in the test realm that a staging-like or dev
# stack imports, never in production, docs/runbooks/local-stack.md) and is idempotent (existing users are skipped).
set -euo pipefail
CONTAINER="${1:?usage: create-users.sh <keycloak container> [count]}"
COUNT="${2:-300}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${KEYCLOAK_ADMIN_PASSWORD:?set KEYCLOAK_ADMIN_PASSWORD (infra/staging.env of the stack)}"
KCADM=(docker exec -i "$CONTAINER" /opt/keycloak/bin/kcadm.sh)
CONFIG=(--config /tmp/kcadm-k6.config)

"${KCADM[@]}" config credentials "${CONFIG[@]}" --server http://localhost:8080/auth --realm master \
  --user "${KEYCLOAK_ADMIN_USER:-admin}" --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null
if [ -z "$("${KCADM[@]}" get clients "${CONFIG[@]}" -r mish -q clientId=mish-e2e --fields clientId --format csv --noquotes)" ]; then
  echo "realm mish of $CONTAINER has no client mish-e2e: this is not a test-realm stack, refusing" >&2
  exit 1
fi
node "$HERE/users.ts" --count "$COUNT" | "${KCADM[@]}" create partialImport "${CONFIG[@]}" -r mish \
  -s ifResourceExists=SKIP -f - >/dev/null
echo "k6 students: $COUNT in realm mish of $CONTAINER (existing ones skipped)"
