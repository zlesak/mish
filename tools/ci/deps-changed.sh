#!/usr/bin/env bash
# Dependency-audit policy (user decision, M1): a PR is blocked by `pnpm audit` only when it changes dependencies.
# Prints "true" when the diff between <base> and <head> touches pnpm-lock.yaml, pnpm-workspace.yaml or any
# package.json (outside prototypes/, which has its own lockfile and is not installed), otherwise "false".
#
# Usage: tools/ci/deps-changed.sh <base-sha> [<head-sha>=HEAD]
set -euo pipefail
base="${1:?base commit required}"
head="${2:-HEAD}"

if git diff --name-only "$base...$head" | grep -Ev '^prototypes/' | grep -Eq '(^|/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$'; then
  echo true
else
  echo false
fi
