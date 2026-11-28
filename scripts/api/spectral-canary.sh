#!/usr/bin/env bash
# Canary for the Spectral rules (.spectral.yaml): only operations marked x-mish-public may go without x-mish-roles,
# x-mish-permission and a 401 response; the exemption is per operation, not per file (DEVCR-V4 F3). Copies docs/api to
# a temporary directory, adds an ordinary operation to rum.yaml without the three, and fails unless Spectral reports
# exactly those three errors for it. The real tree is never touched.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
spectral=(npx --yes @stoplight/spectral-cli@6.17.1)
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
trap 'rm -rf "$dir"' EXIT
mkdir -p "$dir/docs"
cp -R "$repo/docs/api" "$dir/docs/"
cp "$repo/.spectral.yaml" "$dir/"

before="$(cat "$dir/docs/api/rum.yaml")"
perl -0pi -e 's/\ncomponents:\n/\n  \/rum\/stats:\n    get:\n      operationId: getRumStats\n      summary: Canary - an ordinary operation in a file with a public one\n      description: Canary.\n      tags: [rum]\n      responses:\n        \x27200\x27:\n          description: ok\n\ncomponents:\n/' "$dir/docs/api/rum.yaml"
if [[ "$(cat "$dir/docs/api/rum.yaml")" == "$before" ]]; then
  echo "spectral canary: could not plant the operation" >&2
  exit 1
fi

set +e
output="$(cd "$dir" && "${spectral[@]}" lint docs/api/*.yaml --fail-severity=warn 2>&1)"
status=$?
set -e

missing=()
for rule in mish-operation-roles mish-operation-permission mish-unauthorized-response; do
  grep -Eq "${rule}.*paths\./rum/stats\.get" <<<"$output" || missing+=("$rule")
done
if [[ $status -eq 0 || ${#missing[@]} -gt 0 ]] || grep -Eq 'paths\./rum\.post|paths\./flags\.get' <<<"$output"; then
  echo "spectral canary: expected errors for GET /rum/stats only (missing: ${missing[*]:-none}), got exit $status:" >&2
  echo "$output" >&2
  exit 1
fi
echo "spectral canary: the ordinary operation next to a public one was reported (exit $status)"
