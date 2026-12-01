#!/usr/bin/env bash
# KD-05 mutant: proves the secret scanner used in CI fires. Plants a freshly generated, high-entropy API key in a
# temporary directory (never in the repo, so the real tree stays clean without an allowlist), scans it and fails
# unless gitleaks reports exactly that finding.
#
# Usage: tools/guards/gitleaks-canary.sh            (uses `gitleaks` on PATH, else the pinned Docker image)
set -euo pipefail

image="ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f" # local fallback; CI installs the same version
# Under /Users on macOS so Colima can bind-mount it; /tmp elsewhere.
base="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
dir="$(mktemp -d "$base/gitleaks-canary.XXXXXX")"
trap 'rm -rf "$dir"' EXIT

# Freshly random, but a random string can contain a word that gitleaks' generic-api-key rule treats as a stopword
# (measured locally: about 1 draw in 100 is skipped, e.g. a 40-character key with "OVENGOHAX" in it exits 0), so one
# unlucky draw must not fail CI. Each attempt draws a key with an upper-case letter, a lower-case letter, a digit and
# at least 20 distinct characters, scans it, and the guard passes on the first attempt that is reported. A scanner that
# is really broken reports none of ATTEMPTS fresh keys (for a working one that is negligible) and fails.
ATTEMPTS=8
draw() {
  local token=""
  until [[ ${#token} -eq 40 && $token =~ [A-Z] && $token =~ [a-z] && $token =~ [0-9] \
    && $(printf '%s' "$token" | fold -w1 | sort -u | wc -l) -ge 20 ]]; do
    token="$(head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-40)"
  done
  printf '%s' "$token"
}

scan() {
  rm -f "$dir/report.json"
  printf 'export const config = {\n  mishApiKey: "%s",\n};\n' "$(draw)" >"$dir/leak.ts"
  set +e
  if command -v gitleaks >/dev/null 2>&1; then
    gitleaks dir "$dir" --redact --no-banner --report-format json --report-path "$dir/report.json"
  else
    docker run --rm -v "$dir:/scan" "$image" dir /scan --redact --no-banner --report-format json --report-path /scan/report.json
  fi
  status=$?
  set -e
}

found=0
for attempt in $(seq "$ATTEMPTS"); do
  scan
  if [[ $status -eq 1 ]] && grep -q '"RuleID": *"generic-api-key"' "$dir/report.json"; then
    found=1
    break
  fi
  echo "gitleaks canary: attempt $attempt/$ATTEMPTS not reported (exit $status), drawing a new key" >&2
done
if [[ $found -ne 1 ]]; then
  echo "gitleaks canary: none of $ATTEMPTS freshly generated keys was reported as generic-api-key (last exit $status)" >&2
  if [[ -f "$dir/report.json" ]]; then cat "$dir/report.json" >&2; fi
  exit 1
fi
echo "gitleaks canary: planted secret detected (generic-api-key)"
