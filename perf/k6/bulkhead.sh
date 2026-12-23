#!/usr/bin/env bash
# shellcheck source-path=SCRIPTDIR
# Runs the bulkhead scenario (M3-11): k6 bulkhead.js (quiet, then loaded) and, when k6 announces the loaded phase, two parallel
# 150 MB model uploads (perf/upload-150mb.ts, nfr.md: 2 concurrent uploads) for as long as the phase lasts; then the verdict
# (loaded p95 <= 100 ms). Exit 0 = within the limit, 1 = not, 2 = the run itself failed or the load did not happen
# (fewer than 2 uploads succeeded: the "loaded" phase would be a second quiet period).
#
#   STATE_DIR=e2e/.stack perf/k6/bulkhead.sh [https://localhost:9543]       needs the seed (alice, bart) and a free upload zone (30 r/m)
#
# The uploads verify the stack's certificate: ca.pem of STATE_DIR (default infra/.deploy; e2e/.stack* for an e2e
# stack), whatever NODE_EXTRA_CA_CERTS says before. A relative STATE_DIR is taken from the repository root, as stack.sh.
#
# Needs Docker (k6 image grafana/k6:1.0.0) and Node 24. Output files go to a fresh directory under perf/k6/.out/ (git-ignored).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE_URL="${1:-https://localhost:9543}"
LOADED_S="${LOADED_S:-150}"
STATE_DIR="${STATE_DIR:-$ROOT/infra/.deploy}"
case "$STATE_DIR" in /*) ;; *) STATE_DIR="$ROOT/$STATE_DIR" ;; esac
export NODE_EXTRA_CA_CERTS="$STATE_DIR/ca.pem"
OUT="$ROOT/perf/k6/.out/bulkhead-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
echo "== output in $OUT"

docker run --rm --network host -v "$ROOT/perf/k6:/k6:ro" -v "$OUT:/out" -e BASE_URL="$BASE_URL" \
  -e LOADED_S="$LOADED_S" -e SUMMARY_FILE=/out/summary.json grafana/k6:1.0.0 run /k6/bulkhead.js >"$OUT/k6.log" 2>&1 &
K6_PID=$!
trap 'kill "$K6_PID" 2>/dev/null || true' INT TERM

until grep -q BULKHEAD-LOADED-START "$OUT/k6.log"; do
  kill -0 "$K6_PID" 2>/dev/null || { echo "k6 ended before the loaded phase" >&2; cat "$OUT/k6.log" >&2; exit 2; }
  sleep 1
done
echo "== loaded phase: two 150 MB uploads in parallel, repeated for ${LOADED_S} s"
# shellcheck source=./lib/drive-uploads.sh
. "$ROOT/perf/k6/lib/drive-uploads.sh"
drive_uploads $((LOADED_S - 5)) "$OUT" "${UPLOAD_CMD:-node $ROOT/perf/upload-150mb.ts --base-url $BASE_URL --limit-s 120}"
echo "== uploads: $DRIVEN_OK ok, $DRIVEN_FAILED failed"
k6_status=0
wait "$K6_PID" || k6_status=$?
cat "$OUT/k6.log" | tail -n 40
echo "== uploads"; cat "$OUT"/upload-*.log
if [ "$DRIVEN_OK" -lt 2 ]; then
  echo "bulkhead: fewer than 2 uploads succeeded ($DRIVEN_OK ok, $DRIVEN_FAILED failed): no load, the verdict is invalid" >&2
  exit 2
fi
[ -s "$OUT/summary.json" ] || { echo "no summary file: the run failed" >&2; exit 2; }
node "$ROOT/perf/k6/bulkhead-verdict.ts" "$OUT/summary.json" || exit $?
exit "$k6_status"
