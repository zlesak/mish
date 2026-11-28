// LCP and CLS per route (docs/nfr.md, TS-06): p75 of repeated cold loads on the reference network.

/** nfr.md: LCP < 2.5 s, CLS <= 0.1, both at p75. */
export const LCP_LIMIT_MS = 2500;
export const CLS_LIMIT = 0.1;
/** nfr.md "Referenční síť" for LCP: 10 Mbit/s down, 40 ms RTT. */
export const REFERENCE_NETWORK = { downloadBitsPerSecond: 10_000_000, rttMs: 40 } as const;
/** Cold loads per route; with 4 samples p75 (nearest rank) tolerates one outlier of a loaded runner. */
export const SAMPLES = 4;

export interface VitalsSample {
  /** startTime of the last largest-contentful-paint entry, null when none was reported. */
  lcp: number | null;
  /** Sum of layout-shift values without recent input. */
  cls: number;
}

/** Nearest-rank 75th percentile. */
export function p75(values: readonly number[]): number {
  if (values.length === 0) throw new Error('p75 of no samples');
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.75 * sorted.length) - 1]!;
}

export function vitalsProblems(route: string, samples: readonly VitalsSample[]): string[] {
  const problems: string[] = [];
  const lcps = samples.map((s) => s.lcp).filter((v): v is number => v !== null);
  if (lcps.length < samples.length)
    problems.push(
      `${route}: no largest-contentful-paint entry in ${samples.length - lcps.length} of ${samples.length} loads`,
    );
  else if (p75(lcps) >= LCP_LIMIT_MS)
    problems.push(`${route}: LCP p75 ${Math.round(p75(lcps))} ms >= ${LCP_LIMIT_MS} ms`);
  const cls = p75(samples.map((s) => s.cls));
  if (cls > CLS_LIMIT) problems.push(`${route}: CLS p75 ${cls.toFixed(3)} > ${CLS_LIMIT}`);
  return problems;
}
