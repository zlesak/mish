// Verdict of the bulkhead run from the summary file of bulkhead.js: loaded p(95) <= 100 ms (nfr.md, R29; the 2x-quiet part was dropped 1. 12. 2026).
//
//   node perf/k6/bulkhead-verdict.ts <summary.json>      exit 0 within the limits, 1 beyond, 2 unreadable
import { readFileSync } from 'node:fs';
import { verdictFromSummary } from './lib/plan.js';

if (import.meta.main) {
  try {
    const verdict = verdictFromSummary(JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')));
    console.info(
      `bulkhead: quiet p95 ${verdict.quietP95.toFixed(1)} ms, loaded p95 ${verdict.loadedP95.toFixed(1)} ms ` +
        `(${verdict.ratio.toFixed(2)}x quiet, limit ${verdict.limit.toFixed(1)} ms): ${verdict.ok ? 'WITHIN' : 'EXCEEDED'}`,
    );
    process.exit(verdict.ok ? 0 : 1);
  } catch (error) {
    console.error(`bulkhead verdict: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
