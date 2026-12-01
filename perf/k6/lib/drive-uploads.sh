# shellcheck shell=bash
# Sourced by bulkhead.sh (and tested by hand with stub commands): the heavy job of the bulkhead run. Two uploads run in parallel,
# again and again, for `seconds`; every upload that ends with exit 0 counts. A failed upload (zone `upload` 429, clamd, sign-in,
# time-out) is counted too and followed by a pause, so a broken load cannot spin and a run without load cannot pass for one.
#
#   drive_uploads <seconds> <log dir> <upload command prefix>     sets DRIVEN_OK and DRIVEN_FAILED
#   (the command gets `--user alice` / `--user dana` appended)
drive_uploads() {
  local seconds="$1" out="$2" cmd="$3" started=$SECONDS a b
  DRIVEN_OK=0
  DRIVEN_FAILED=0
  while [ $((SECONDS - started)) -lt "$seconds" ]; do
    # shellcheck disable=SC2086  # the command prefix is meant to be word-split
    $cmd --user alice >>"$out/upload-1.log" 2>&1 &
    a=$!
    # shellcheck disable=SC2086
    $cmd --user dana >>"$out/upload-2.log" 2>&1 &
    b=$!
    local failed=0
    if wait "$a"; then DRIVEN_OK=$((DRIVEN_OK + 1)); else DRIVEN_FAILED=$((DRIVEN_FAILED + 1)); failed=1; fi
    if wait "$b"; then DRIVEN_OK=$((DRIVEN_OK + 1)); else DRIVEN_FAILED=$((DRIVEN_FAILED + 1)); failed=1; fi
    [ "$failed" = 0 ] || sleep "${UPLOAD_BACKOFF_S:-5}"
  done
}
