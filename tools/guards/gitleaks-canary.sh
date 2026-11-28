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

token="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-40)"
printf 'export const config = {\n  mishApiKey: "%s",\n};\n' "$token" >"$dir/leak.ts"

set +e
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks dir "$dir" --redact --no-banner --report-format json --report-path "$dir/report.json"
else
  docker run --rm -v "$dir:/scan" "$image" dir /scan --redact --no-banner --report-format json --report-path /scan/report.json
fi
status=$?
set -e

if [[ $status -ne 1 ]]; then
  echo "gitleaks canary: expected exit code 1 (leak found), got $status" >&2
  exit 1
fi
if ! grep -q '"RuleID": *"generic-api-key"' "$dir/report.json"; then
  echo "gitleaks canary: planted key not reported as generic-api-key" >&2
  cat "$dir/report.json" >&2
  exit 1
fi
echo "gitleaks canary: planted secret detected (generic-api-key)"
