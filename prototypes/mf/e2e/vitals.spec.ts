import { test, type Browser } from '@playwright/test';
import { NETWORK, percentile, round, throttle, VITALS_INIT, writeResult, type NetworkProfile } from './lib';

const RUNS = Number(process.env.RUNS ?? 5);
const rendered = () => performance.getEntriesByName('mish:model-rendered').length > 0;

async function coldPage(browser: Browser, profile: NetworkProfile) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(VITALS_INIT);
  await throttle(page, profile);
  return { context, page };
}

const summary = (xs: number[]) => ({ runs: xs.map((x) => round(x)), p75: round(percentile(xs, 75)), min: round(Math.min(...xs)), max: round(Math.max(...xs)) });
const results: Record<string, unknown> = { runsPerCase: RUNS, cpuThrottling: 'none (Apple Silicon Mac, see README)', cache: 'cold: new context + cache disabled per run' };
const save = () => writeResult('vitals', results);

test('LCP and CLS on the LCP reference network (cold cache)', async ({ browser }) => {
  const pages = [
    { path: '/', scene: false },
    { path: '/models', scene: false },
    { path: '/models/ukazka', scene: true },
    { path: '/chapters/kosti-dolni-koncetiny', scene: true },
  ];
  const out: Record<string, unknown> = {};
  for (const p of pages) {
    const lcp: number[] = [];
    const cls: number[] = [];
    const lcpElements = new Set<string>();
    for (let i = 0; i < RUNS; i++) {
      const { context, page } = await coldPage(browser, NETWORK.lcp);
      await page.goto(p.path);
      if (p.scene) await page.waitForFunction(rendered, null, { timeout: 120_000 });
      else await page.getByRole('heading', { level: 1 }).waitFor();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(300);
      const v = await page.evaluate(() => (window as any).__vitals);
      const last = v.lcp[v.lcp.length - 1];
      lcp.push(last.t);
      lcpElements.add(last.el);
      cls.push(v.cls);
      await context.close();
    }
    out[p.path] = { lcpMs: summary(lcp), cls: { runs: cls.map((c) => round(c, 4)), p75: round(percentile(cls, 75), 4) }, lcpElements: [...lcpElements] };
    console.log(p.path, JSON.stringify(out[p.path]));
  }
  results.lcpCls = { network: NETWORK.lcp.name, pages: out };
  save();
});

test('time to first model render on the model reference network', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  // A) cold direct open of a detail URL: navigation start -> first frame with the textured model
  for (const path of ['/models/ukazka', '/chapters/kosti-dolni-koncetiny']) {
    const ms: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const { context, page } = await coldPage(browser, NETWORK.model);
      await page.goto(path);
      await page.waitForFunction(rendered, null, { timeout: 120_000 });
      const m = await page.evaluate(() => {
        const e = performance.getEntriesByName('mish:model-rendered')[0] as PerformanceMark;
        return { t: e.startTime, coverage: (e.detail as any).coverage };
      });
      if (!(m.coverage > 0)) throw new Error(`model not visible on ${path}`);
      ms.push(m.t);
      await context.close();
    }
    out[`cold ${path}`] = summary(ms);
    console.log(path, JSON.stringify(out[`cold ${path}`]));
  }
  // B) in-app: models list already loaded, click "Otevřít model" -> rendered (viewer + three + model still to download)
  for (const name of ['Ukázkový', 'Stehenní']) {
    const ms: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const { context, page } = await coldPage(browser, NETWORK.model);
      await page.goto('/models');
      await page.getByRole('heading', { level: 1, name: 'Modely' }).waitFor();
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.addEventListener('click', (e) => ((window as any).__clickAt = e.timeStamp), { capture: true, once: true }));
      await page.getByRole('link', { name: new RegExp(`Otevřít model ${name}`) }).click();
      await page.waitForFunction(rendered, null, { timeout: 120_000 });
      ms.push(await page.evaluate(() => performance.getEntriesByName('mish:model-rendered')[0].startTime - (window as any).__clickAt));
      await context.close();
    }
    out[`click list -> ${name}`] = summary(ms);
    console.log(name, JSON.stringify(out[`click list -> ${name}`]));
  }
  results.modelRender = { network: NETWORK.model.name, targetMs: 5000, cases: out };
  save();
});

test('INP (indicative): navigation clicks that load a remote', async ({ browser }) => {
  const worst: number[] = [];
  const all: unknown[] = [];
  for (let i = 0; i < RUNS; i++) {
    const { context, page } = await coldPage(browser, NETWORK.lcp);
    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.waitForLoadState('networkidle');
    await page.getByRole('navigation').getByRole('link', { name: 'Modely' }).click();
    await page.getByRole('heading', { level: 1, name: 'Modely' }).waitFor();
    await page.getByRole('navigation').getByRole('link', { name: 'Kapitoly' }).click();
    await page.getByRole('heading', { level: 1, name: 'Kapitoly' }).waitFor();
    await page.waitForTimeout(300);
    const events = await page.evaluate(() => (window as any).__vitals.events as { duration: number; name: string }[]);
    // entries below the 16 ms observer threshold are not reported: then the interaction took < 16 ms
    worst.push(events.length ? Math.max(...events.map((e) => e.duration)) : 0);
    all.push(events);
    await context.close();
  }
  results.inp = { note: 'max Event Timing duration per run over 2 clicks; 0 = no event >= 16 ms', runs: worst, p75: percentile(worst, 75), events: all };
  console.log('INP', JSON.stringify(results.inp));
  save();
});
