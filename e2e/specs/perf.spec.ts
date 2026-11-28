// LCP and CLS per route (docs/nfr.md, TS-06, VO-01): every route the app links to, plus the scene routes, loaded cold
// SAMPLES times on the reference network (10 Mbit/s, 40 ms RTT, Chrome DevTools emulation) and judged at p75.
// Runs in its own project after the functional suite, one load at a time, so the numbers are not other tests' noise.
// Results: test-results/vitals/<route>.json (CI artifact) and one console line per route.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { notSwept, routeList } from '../lib/route-list';
import { settle } from '../lib/routes';
import { REFERENCE_NETWORK, SAMPLES, vitalsProblems, type VitalsSample } from '../lib/vitals';

test.describe.configure({ mode: 'serial' });

/** Collects LCP and CLS from the first paint (buffered observers registered before any page script). */
const observeVitals = () => {
  const vitals = { lcp: null as number | null, cls: 0 };
  (window as unknown as { __vitals: typeof vitals }).__vitals = vitals;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) vitals.lcp = entry.startTime;
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[])
      if (!entry.hadRecentInput) vitals.cls += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
};

/** One cold load (fresh context = empty cache and no service worker) on the reference network. */
async function sample(browser: Browser, baseURL: string, route: string): Promise<VitalsSample> {
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, locale: 'cs-CZ' });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: REFERENCE_NETWORK.rttMs,
      downloadThroughput: REFERENCE_NETWORK.downloadBitsPerSecond / 8,
      uploadThroughput: REFERENCE_NETWORK.downloadBitsPerSecond / 8,
    });
    await page.addInitScript(observeVitals);
    await page.goto(route);
    await settle(page);
    // Layout shifts after the content settled still count (e.g. a late remote); read once the network is idle.
    return await page.evaluate(() => ({ ...(window as unknown as { __vitals: VitalsSample }).__vitals }));
  } finally {
    await context.close();
  }
}

test(
  'LCP < 2.5 s and CLS <= 0.1 at p75 on every route (reference network)',
  { tag: ['@perf'] },
  async ({ browser, baseURL }) => {
    test.setTimeout(600_000);
    // Every listed page a visitor can open (role routes need a sign-in first; the route sweep covers them).
    const found = routeList.filter((r) => !r.role && !notSwept[r.template]).map((r) => r.path);
    const dir = path.resolve(import.meta.dirname, '../test-results/vitals');
    mkdirSync(dir, { recursive: true });
    const problems: string[] = [];
    for (const route of found) {
      const samples: VitalsSample[] = [];
      for (let i = 0; i < SAMPLES; i++) samples.push(await sample(browser, baseURL!, route));
      const lcp = samples.map((s) => (s.lcp === null ? '–' : Math.round(s.lcp))).join(' / ');
      console.log(`${route}: LCP ${lcp} ms, CLS ${samples.map((s) => s.cls.toFixed(3)).join(' / ')}`);
      const name = route === '/' ? 'home' : route.slice(1).replaceAll('/', '_');
      writeFileSync(
        path.join(dir, `${name}.json`),
        JSON.stringify({ route, network: REFERENCE_NETWORK, samples }, null, 2),
      );
      problems.push(...vitalsProblems(route, samples));
    }
    expect(problems).toEqual([]);
  },
);
