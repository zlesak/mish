// LCP and CLS per route (docs/nfr.md, TS-06): p75 of repeated cold loads on the reference network.
import type { Page } from '@playwright/test';

/** nfr.md: LCP < 2.5 s, CLS <= 0.1, both at p75. */
export const LCP_LIMIT_MS = 2500;
export const CLS_LIMIT = 0.1;
/** nfr.md "Referenční síť" for LCP: 10 Mbit/s down, 40 ms RTT. */
export const REFERENCE_NETWORK = { downloadBitsPerSecond: 10_000_000, rttMs: 40 } as const;
/** nfr.md "Síť pro první zobrazení modelu": 50 Mbit/s down, 20 ms RTT. */
export const MODEL_NETWORK = { downloadBitsPerSecond: 50_000_000, rttMs: 20 } as const;
/** nfr.md "První zobrazení modelu": < 5 s from opening the detail to the textured scene. */
export const FIRST_MODEL_LIMIT_MS = 5000;
/** Cold loads per route; with 4 samples p75 (nearest rank) tolerates one outlier of a loaded runner. */
export const SAMPLES = 4;

export interface VitalsSample {
  /** startTime of the last largest-contentful-paint entry, null when none was reported. */
  lcp: number | null;
  /** Sum of layout-shift values without recent input. */
  cls: number;
  /** Diagnostics: the counted shifts with the elements that moved (largest first in the report). */
  shifts?: { value: number; at: number; sources: { node: string; from: string; to: string }[] }[];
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

interface VitalsWindow {
  __vitals: VitalsSample;
  __vitalsFlush: () => void;
}

/**
 * Init script (page.addInitScript): buffered LCP and CLS observers registered before any page script, plus a flush
 * for readVitals: takeRecords() hands over entries whose (low-priority) observer callback has not run yet.
 */
export function observeVitals(): void {
  const w = window as unknown as VitalsWindow;
  const vitals: VitalsSample = { lcp: null, cls: 0, shifts: [] };
  type Source = { node?: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly };
  const describe = (node: Node | null | undefined): string => {
    if (!node) return '(gone)';
    const el = node instanceof Element ? node : node.parentElement;
    if (!el) return node.nodeName;
    const cls =
      typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '';
    const text = (el.textContent ?? '').trim().slice(0, 30);
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}${text ? ` "${text}"` : ''}`;
  };
  const rect = (r: DOMRectReadOnly) =>
    `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`;
  const onLcp = (entries: PerformanceEntryList) => {
    for (const entry of entries) vitals.lcp = entry.startTime;
  };
  const onShift = (entries: PerformanceEntryList) => {
    for (const entry of entries as (PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
      sources?: Source[];
    })[])
      if (!entry.hadRecentInput) {
        vitals.cls += entry.value;
        vitals.shifts!.push({
          value: entry.value,
          at: Math.round(entry.startTime),
          sources: (entry.sources ?? []).map((src) => ({
            node: describe(src.node),
            from: rect(src.previousRect),
            to: rect(src.currentRect),
          })),
        });
      }
  };
  const lcp = new PerformanceObserver((list) => onLcp(list.getEntries()));
  lcp.observe({ type: 'largest-contentful-paint', buffered: true });
  const shift = new PerformanceObserver((list) => onShift(list.getEntries()));
  shift.observe({ type: 'layout-shift', buffered: true });
  w.__vitals = vitals;
  w.__vitalsFlush = () => {
    onLcp(lcp.takeRecords());
    onShift(shift.takeRecords());
  };
}

/** How long readVitals waits for Chromium to report the LCP of a page that has already painted. */
export const LCP_REPORT_WAIT_MS = 15_000;

/**
 * Reads the page's vitals once it is settled. Chromium reports an LCP entry only after the paint is presented, and
 * delivers it to observers in a low-priority task, so on a loaded runner a page that settled (networkidle) can still
 * have no entry yet: the old read raced that and sometimes recorded "no LCP" (seen on /informace, M2-14b). Here the
 * read waits for the entry (flushing the observers each poll) and only a page that never reports one records null.
 */
export async function readVitals(page: Page): Promise<VitalsSample> {
  await page
    .waitForFunction(
      () => {
        const w = window as unknown as VitalsWindow;
        w.__vitalsFlush();
        return w.__vitals.lcp !== null;
      },
      undefined,
      { timeout: LCP_REPORT_WAIT_MS },
    )
    .catch((error: unknown) => {
      // No entry within the wait: recorded as null and reported by vitalsProblems; anything else is a real failure.
      if (!(error instanceof Error && error.name === 'TimeoutError')) throw error;
    });
  return page.evaluate(() => {
    const w = window as unknown as VitalsWindow;
    w.__vitalsFlush();
    return { ...w.__vitals };
  });
}
