#!/usr/bin/env bash
# Canaries for the Spectral rules (.spectral.yaml). Each copies docs/api, the ruleset and its functions to a temporary
# directory, plants one mutant and fails unless Spectral reports exactly what the rule is for. The real tree is never
# touched.
#  1. Only operations marked x-mish-public may go without x-mish-roles, x-mish-permission and a 401 response; the
#     exemption is per operation, not per file (DEVCR-V4 F3): an ordinary operation added to rum.yaml without the three.
#  2. A response a student can get never carries a quiz answer key (#73, AUTH-025): QuickChapter gains
#     quizzes[].answers, which every student-callable chapter read and search returns.
#  2b. The same rule finds the key by the schema's x-mish-answer-key marker, not by name: QuickChapter gains a field
#     areaHint holding TextureClickAnswerKey.
#  3. x-mish-answer-key: false only where answerKeyAllowList.js allows it: a new exemption on a property `answers`.
#  4. Every answer-key schema carries x-mish-answer-key: true: a new HotspotAnswerKey without it.
#  5. (ADR 0006, S2) the attempt a student gets never carries the ordering key: Attempt gains correctOrder.
#  6. (R45) the outcome exemption is allowed only on the result item: AttemptSummary gains outcome with the marker false.
#  7. (R47) the key may be revealed only where the allow-list says: Attempt gains a hint with x-mish-answer-key-reveal.
#  8. (R47) the reveal marker is what lets correctAnswer through: without it getQuizResult carries the key.
#  9. (ADR 0006) a question's `key` must hold a marked key schema: OrderingQuestionWithKey.key becomes a bare object.
# 10. (R47, DEVCR-M3-1 NIT 1) the reveal lets through only CorrectAnswer: correctAnswer pointing at QuizWithAnswers.
# 11. (ADR 0007) x-mish-status marks a contract described ahead and has only the value planned: a typo `plannned`.
# 12. (ADR 0008 R76, DEVCR-AN-1 M3) an area name the student should have picked is the key in his terms: WeakSpot gains
#     an `areaHint` holding LearningArea without the R47 reveal, which getMyLearningSummary then returns.
# 13. (ADR 0009 R88, R50) the texture key is an area id: a texture question's letters gain `areaId` – caught by name
#     now that TextureClickAnswerKey no longer has a property called areaColor.
# 14. (ASM-071) the texture key of a result names the area and is a key schema too: QuickQuizResult, which the result
#     lists return, gains a field areaHint holding TextureClickCorrectAnswer.
# 15. (ASM-071) every *CorrectAnswer schema carries x-mish-answer-key: true: a new HotspotCorrectAnswer without it.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
spectral=(npx --yes @stoplight/spectral-cli@6.17.1)

# copy_tree <dir>: what Spectral needs, laid out as in the repo.
copy_tree() {
  mkdir -p "$1/docs" "$1/scripts/api"
  cp -R "$repo/docs/api" "$1/docs/"
  cp -R "$repo/scripts/api/spectral-functions" "$1/scripts/api/"
  cp "$repo/.spectral.yaml" "$1/"
}

# --- 1. the public exemption is per operation ---------------------------------------------------------------------
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
trap 'rm -rf "$dir"' EXIT
copy_tree "$dir"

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

# --- 2. no answer key in a student's response (#73) -----------------------------------------------------------------
rm -rf "$dir"
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
copy_tree "$dir"

before="$(cat "$dir/docs/api/chapter.yaml")"
perl -0pi -e 's/(\n    QuickChapter:\n.*?\n          properties:\n)/$1            quizzes:\n              type: array\n              items:\n                type: object\n                properties:\n                  answers:\n                    type: array\n                    items:\n                      type: string\n/s' "$dir/docs/api/chapter.yaml"
if [[ "$(cat "$dir/docs/api/chapter.yaml")" == "$before" ]]; then
  echo "spectral canary: could not plant quizzes[].answers in QuickChapter" >&2
  exit 1
fi

set +e
output="$(cd "$dir" && "${spectral[@]}" lint docs/api/*.yaml --fail-severity=warn 2>&1)"
status=$?
set -e

# The rule reports the property where it is defined (QuickChapter) and every student-callable operation that reaches
# it through a $ref chain of another file (searchChapters: search.yaml → chapter.yaml); nothing else may fail.
others="$(grep -E ' error ' <<<"$output" | grep -v 'mish-student-no-answer-key' || true)"
if [[ $status -eq 0 ]] || ! grep -Eq 'mish-student-no-answer-key.*QuickChapter.*quizzes\.items\.properties\.answers' <<<"$output" \
  || ! grep -Eq 'mish-student-no-answer-key.*paths\./search/chapters\.get' <<<"$output" || [[ -n "$others" ]]; then
  echo "spectral canary: expected mish-student-no-answer-key for QuickChapter quizzes[].answers only, got exit $status:" >&2
  echo "$output" >&2
  exit 1
fi
echo "spectral canary: the answer key in a student's response was reported (exit $status)"

# --- 2b. the answer key is found by identity, not by name (DEVCR-M2-1 MAJOR 1) --------------------------------------
# TextureClickAnswerKey is a key schema; the schema is
# marked x-mish-answer-key and the marker must survive the $ref into a field with an innocent name.
rm -rf "$dir"
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
copy_tree "$dir"

before="$(cat "$dir/docs/api/chapter.yaml")"
perl -0pi -e 's/(\n    QuickChapter:\n.*?\n          properties:\n)/$1            areaHint:\n              \$ref: \x27.\/quiz.yaml#\/components\/schemas\/TextureClickAnswerKey\x27\n/s' "$dir/docs/api/chapter.yaml"
if [[ "$(cat "$dir/docs/api/chapter.yaml")" == "$before" ]]; then
  echo "spectral canary: could not plant areaHint -> TextureClickAnswerKey in QuickChapter" >&2
  exit 1
fi

set +e
output="$(cd "$dir" && "${spectral[@]}" lint docs/api/*.yaml --fail-severity=warn 2>&1)"
status=$?
set -e

others="$(grep -E ' error ' <<<"$output" | grep -v 'mish-student-no-answer-key' || true)"
if [[ $status -eq 0 ]] || ! grep -Eq 'mish-student-no-answer-key.*schema marked x-mish-answer-key' <<<"$output" \
  || [[ -n "$others" ]]; then
  echo "spectral canary: expected mish-student-no-answer-key for areaHint (TextureClickAnswerKey), got exit $status:" >&2
  echo "$output" >&2
  exit 1
fi
echo "spectral canary: an answer-key schema under an innocent name was reported (exit $status)"

# --- 3. an x-mish-answer-key: false exemption outside the allow-list (M2-1 re-review NIT A) -------------------------
rm -rf "$dir"
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
copy_tree "$dir"

before="$(cat "$dir/docs/api/quiz.yaml")"
perl -0pi -e 's/(\n    TextureClickAnswerKey:\n)/\n    QuizHint:\n      type: object\n      properties:\n        answers:\n          type: array\n          x-mish-answer-key: false\n          items:\n            type: string\n$1/' "$dir/docs/api/quiz.yaml"
if [[ "$(cat "$dir/docs/api/quiz.yaml")" == "$before" ]]; then
  echo "spectral canary: could not plant the exemption" >&2
  exit 1
fi

set +e
output="$(cd "$dir" && "${spectral[@]}" lint docs/api/*.yaml --fail-severity=warn 2>&1)"
status=$?
set -e
others="$(grep -E ' error ' <<<"$output" | grep -v 'mish-answer-key-markers' || true)"
if [[ $status -eq 0 ]] || ! grep -Eq 'mish-answer-key-markers.*QuizHint\.properties\.answers' <<<"$output" || [[ -n "$others" ]]; then
  echo "spectral canary: expected mish-answer-key-markers for QuizHint.answers, got exit $status:" >&2
  echo "$output" >&2
  exit 1
fi
echo "spectral canary: an exemption outside the allow-list was reported (exit $status)"

# --- 4. a new answer-key schema without the marker (M2-1 re-review NIT B) ---------------------------------------------
rm -rf "$dir"
dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
copy_tree "$dir"

before="$(cat "$dir/docs/api/quiz.yaml")"
perl -0pi -e 's/(\n    TextureClickAnswerKey:\n)/\n    HotspotAnswerKey:\n      type: object\n      properties:\n        x:\n          type: number\n$1/' "$dir/docs/api/quiz.yaml"
if [[ "$(cat "$dir/docs/api/quiz.yaml")" == "$before" ]]; then
  echo "spectral canary: could not plant HotspotAnswerKey" >&2
  exit 1
fi

set +e
output="$(cd "$dir" && "${spectral[@]}" lint docs/api/*.yaml --fail-severity=warn 2>&1)"
status=$?
set -e
others="$(grep -E ' error ' <<<"$output" | grep -v 'mish-answer-key-markers' | grep -v 'oas3-unused-component' || true)"
if [[ $status -eq 0 ]] || ! grep -Eq 'mish-answer-key-markers.*HotspotAnswerKey' <<<"$output" || [[ -n "$others" ]]; then
  echo "spectral canary: expected mish-answer-key-markers for HotspotAnswerKey, got exit $status:" >&2
  echo "$output" >&2
  exit 1
fi
echo "spectral canary: an unmarked answer-key schema was reported (exit $status)"

# --- 5–9: the M3 contract (ADR 0006) ------------------------------------------------------------------------------
# mutant <name> <file> <perl expression> <rule> <regex the rule's report must match>
# Plants one change in a fresh copy and fails unless Spectral reports <rule> matching <regex> and no other error.
mutant() {
  local name="$1" file="$2" expr="$3" rule="$4" expect="$5"
  rm -rf "$dir"
  dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/spectral-canary.XXXXXX")"
  copy_tree "$dir"
  local before
  before="$(cat "$dir/docs/api/$file")"
  perl -0pi -e "$expr" "$dir/docs/api/$file"
  if [[ "$(cat "$dir/docs/api/$file")" == "$before" ]]; then
    echo "spectral canary: could not plant $name" >&2
    exit 1
  fi
  set +e
  output="$(cd "$dir" && "${spectral[@]}" lint docs/api/*.yaml --fail-severity=warn 2>&1)"
  status=$?
  set -e
  others="$(grep -E ' error ' <<<"$output" | grep -v "$rule" || true)"
  if [[ $status -eq 0 ]] || ! grep -Eq "${rule}.*${expect}" <<<"$output" || [[ -n "$others" ]]; then
    echo "spectral canary: expected $rule for $name, got exit $status:" >&2
    echo "$output" >&2
    exit 1
  fi
  echo "spectral canary: $name was reported (exit $status)"
}

mutant 'correctOrder in Attempt' assessment.yaml \
  's/(\n    Attempt:\n.*?\n          properties:\n)/$1            correctOrder:\n              type: array\n              items:\n                type: string\n/s' \
  mish-student-no-answer-key 'startQuizAttempt.*property "correctOrder"'

mutant 'outcome exemption outside the allow-list' assessment.yaml \
  's/(\n    AttemptSummary:\n.*?\n          properties:\n)/$1            outcome:\n              type: string\n              x-mish-answer-key: false\n/s' \
  mish-answer-key-markers 'AttemptSummary\.allOf\.1\.properties\.outcome'

mutant 'a reveal outside the allow-list' assessment.yaml \
  's/(\n    Attempt:\n.*?\n          properties:\n)/$1            hint:\n              x-mish-answer-key-reveal: R47\n              allOf:\n                - \$ref: \x27#\/components\/schemas\/CorrectAnswer\x27\n/s' \
  mish-answer-key-markers 'Attempt\.allOf\.1\.properties\.hint'

mutant 'correctAnswer without its reveal marker' assessment.yaml \
  's/\n          x-mish-answer-key-reveal: R47\n/\n/' \
  mish-student-no-answer-key 'getQuizResult.*schema marked x-mish-answer-key'

mutant 'an unmarked question key' quiz.yaml \
  's/(\n    OrderingQuestionWithKey:\n.*?\n            key:\n)              \$ref: [^\n]+\n/$1              type: object\n/s' \
  mish-answer-key-markers 'OrderingQuestionWithKey\.allOf\.1\.properties\.key'

mutant 'a reveal holding the whole quiz key' assessment.yaml \
  's/(x-mish-answer-key-reveal: R47\n(?:.*\n)*?          allOf:\n            - )\$ref: \x27#\/components\/schemas\/CorrectAnswer\x27/$1\$ref: \x27.\/quiz.yaml#\/components\/schemas\/QuizWithAnswers\x27/' \
  mish-answer-key-markers 'QuizResultItem\.properties\.correctAnswer: a revealed key must be exactly'

# --- 11: the v1.1 contract (ADR 0007) -----------------------------------------------------------------------------
mutant 'an unknown x-mish-status' course.yaml \
  's/(operationId: listCourses\n(?:.*\n)*?      x-mish-status: )planned/$1plannned/' \
  mish-status-known 'listCourses|x-mish-status'

# --- 12: the phase 3 contract (ADR 0008) --------------------------------------------------------------------------
mutant 'an area name outside the R47 reveal' analytics.yaml \
  's/(\n    WeakSpot:\n(?:.*\n)*?      properties:\n)/$1        areaHint:\n          \$ref: \x27#\/components\/schemas\/LearningArea\x27\n/' \
  mish-student-no-answer-key 'getMyLearningSummary.*schema marked x-mish-answer-key'

# --- 13: stable area ids (ADR 0009 R88, ASM-068, R50) ---------------------------------------------------------------
# The texture key is an area id since PV-6: once `areaColor` left TextureClickAnswerKey, the name net must still catch
# an `areaId` that reaches a student's attempt (the letter → area mapping is the key in the student's terms).
mutant 'areaId in the letters of a texture question' assessment.yaml \
  's/(\n                  letter:\n                    \$ref: \x27#\/components\/schemas\/AreaLetter\x27\n)/$1                  areaId:\n                    type: string\n/' \
  mish-student-no-answer-key 'property "areaId"'

# --- 14 and 15: the key of a result (ASM-071) ----------------------------------------------------------------------
mutant 'the texture key of a result in a result list' assessment.yaml \
  's/(\n    QuickQuizResult:\n(?:.*\n)*?          properties:\n)/$1            areaHint:\n              \$ref: \x27#\/components\/schemas\/TextureClickCorrectAnswer\x27\n/' \
  mish-student-no-answer-key 'listQuizResults.*schema marked x-mish-answer-key'

mutant 'an unmarked key of a result' assessment.yaml \
  's/(\n    TextureClickCorrectAnswer:\n)/\n    HotspotCorrectAnswer:\n      type: object\n      properties:\n        x:\n          type: number\n$1/' \
  mish-answer-key-markers 'HotspotCorrectAnswer'

