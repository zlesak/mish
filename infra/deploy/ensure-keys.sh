#!/usr/bin/env bash
# Fills the stack's generated secrets that the template leaves empty (ADR 0008 R73): ANALYTICS_LEARNER_KEY, the HMAC
# key of the learner pseudonym. The app refuses a public or short key in production, so a key from the repo can never
# re-identify learners. Writes a fresh `openssl rand -hex 32` only when the variable is missing or empty, so a key that
# is already set (and the pseudonyms made with it) is never replaced. Run it once after `cp infra/staging.env.example`.
# On a VM keep the result in staging.env.sops: a lost key starts a new series of pseudonyms (runbook deploy.md).
#
#   infra/deploy/ensure-keys.sh [env-file]     (default infra/staging.env)
set -euo pipefail
INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${1:-${ENV_FILE:-$INFRA/staging.env}}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (cp infra/staging.env.example infra/staging.env)" >&2; exit 2; }
if grep -q '^ANALYTICS_LEARNER_KEY=.' "$ENV_FILE"; then
  echo "ANALYTICS_LEARNER_KEY already set in $ENV_FILE"
  exit 0
fi
key="$(openssl rand -hex 32)"
tmp="$(mktemp "$ENV_FILE.XXXXXX")"
grep -v '^ANALYTICS_LEARNER_KEY=' "$ENV_FILE" >"$tmp" || true
echo "ANALYTICS_LEARNER_KEY=$key" >>"$tmp"
chmod --reference="$ENV_FILE" "$tmp" 2>/dev/null || chmod "$(stat -f %Lp "$ENV_FILE")" "$tmp"
mv "$tmp" "$ENV_FILE"
echo "ANALYTICS_LEARNER_KEY generated in $ENV_FILE"
