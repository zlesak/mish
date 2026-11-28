#!/usr/bin/env bash
# Mutant for check-matrix.sh: copies docs/security and docs/api to a temporary directory, lets admin past the role gate
# of createChapter (x-mish-roles [teacher] → [teacher, admin], against D2) and fails unless the check reports exactly
# that operation. Proves the CI step can go red; the real tree is never touched.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/matrix-canary.XXXXXX")"
trap 'rm -rf "$dir"' EXIT
mkdir -p "$dir/docs"
cp -R "$repo/docs/security" "$repo/docs/api" "$dir/docs/"

before="$(cat "$dir/docs/api/chapter.yaml")"
perl -0pi -e 's/(x-mish-roles: )\[teacher\](\s+x-mish-permission: \[chapter\.create\])/$1\[teacher, admin\]$2/' "$dir/docs/api/chapter.yaml"
if [[ "$(cat "$dir/docs/api/chapter.yaml")" == "$before" ]]; then
  echo "matrix canary: could not plant the mutant (createChapter x-mish-roles not found)" >&2
  exit 1
fi

set +e
output="$("$repo/scripts/security/check-matrix.sh" "$dir" 2>&1)"
status=$?
set -e

if [[ $status -ne 1 ]] || ! grep -q 'createChapter (chapter.yaml): x-mish-roles \[teacher, admin\] != matrix \[teacher\]' <<<"$output"; then
  echo "matrix canary: expected exit 1 reporting createChapter, got $status:" >&2
  echo "$output" >&2
  exit 1
fi
echo "matrix canary: the check caught the changed x-mish-roles (exit $status)"
