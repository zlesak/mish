import { expect, test } from '@playwright/test';
import { classify, fileMap, recordDownloads, round, writeResult, type Bucket } from './lib';

// nfr.md "Rozpočty velikosti" (gzip JS for the first load of a route), kB = 1000 B
const BUDGET = { shell: 80, singletons: 150, 'viewer+three': 250, remoteEntry: 10, remote: 100, routeNoScene: 350, routeScene: 600 };

const routes = [
  { path: '/', scene: false, ready: 'heading' },
  { path: '/models', scene: false, ready: 'heading' },
  { path: '/chapters', scene: false, ready: 'heading' },
  { path: '/models/ukazka', scene: true, ready: 'model' },
  { path: '/chapters/kosti-dolni-koncetiny', scene: true, ready: 'model' },
];

test('gzip JS per route and per part vs nfr.md budgets', async ({ browser }) => {
  const map = fileMap();
  const out: any[] = [];
  for (const r of routes) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const downloads = recordDownloads(page);
    await page.goto(r.path);
    if (r.ready === 'model') await page.waitForFunction(() => performance.getEntriesByName('mish:model-rendered').length > 0, null, { timeout: 60_000 });
    else await page.getByRole('heading', { level: 1 }).waitFor();
    await page.waitForLoadState('networkidle');
    await context.close();

    const js = downloads.filter((d) => d.path.endsWith('.js')).map((d) => ({ ...d, ...classify(d.path, map) }));
    const byBucket: Partial<Record<Bucket, number>> = {};
    const byRemote: Record<string, { remoteEntry: number; remote: number }> = {};
    for (const d of js) {
      byBucket[d.bucket] = (byBucket[d.bucket] ?? 0) + d.encodedBytes;
      if (d.bucket === 'remoteEntry' || d.bucket === 'remote') {
        byRemote[d.app] ??= { remoteEntry: 0, remote: 0 };
        byRemote[d.app][d.bucket] += d.encodedBytes;
      }
    }
    const kB = (b?: number) => round((b ?? 0) / 1000, 1);
    const total = js.reduce((s, d) => s + d.encodedBytes, 0);
    const css = downloads.filter((d) => d.path.endsWith('.css')).reduce((s, d) => s + d.encodedBytes, 0);
    out.push({
      route: r.path,
      scene: r.scene,
      jsFiles: js.length,
      totalJsKB: kB(total),
      budgetKB: r.scene ? BUDGET.routeScene : BUDGET.routeNoScene,
      cssKB: kB(css),
      shellKB: kB(byBucket.shell),
      singletonsKB: kB(byBucket.singletons),
      viewerThreeKB: kB(byBucket['viewer+three']),
      remotes: Object.fromEntries(Object.entries(byRemote).map(([k, v]) => [k, { remoteEntryKB: kB(v.remoteEntry), entryChunkKB: kB(v.remote) }])),
      files: js.map(({ path, bucket, shared, encodedBytes }) => ({ path, bucket, shared, kB: kB(encodedBytes) })),
    });
  }
  writeResult('sizes', { unit: 'kB = 1000 B, gzip level 6 as served by scripts/serve.mjs (encoded body size from Playwright)', budgetKB: BUDGET, routes: out });
  console.table(out.map(({ files, remotes, ...rest }) => ({ ...rest, remotes: JSON.stringify(remotes) })));

  // The test records; it fails only on the hard architectural limits, budget verdicts go to the report.
  for (const r of out) expect(r.viewerThreeKB === 0 || r.scene, `${r.route}: no three on a route without a scene (VO-02)`).toBeTruthy();
});
