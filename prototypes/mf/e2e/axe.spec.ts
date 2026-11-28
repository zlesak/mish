import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeResult } from './lib';

const pages = [
  { path: '/', ready: 'heading' },
  { path: '/models', ready: 'heading' },
  { path: '/models/ukazka', ready: 'model' },
  { path: '/chapters', ready: 'heading' },
  { path: '/chapters/kosti-dolni-koncetiny', ready: 'model' },
];
const results: Record<string, unknown> = {};

for (const p of pages) {
  test(`axe ${p.path}`, async ({ page }) => {
    await page.goto(p.path);
    if (p.ready === 'model') {
      await page.waitForFunction(() => performance.getEntriesByName('mish:model-rendered').length > 0, null, { timeout: 60_000 });
    } else {
      await page.getByRole('heading', { level: 1 }).waitFor();
    }
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    const v = r.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.length, help: x.help }));
    results[p.path] = { violations: v, passes: r.passes.length, axeVersion: r.testEngine.version };
    writeResult('axe', { tags: 'wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, best-practice', pages: results });
    console.log(p.path, JSON.stringify(v));
    expect(v.filter((x) => x.impact === 'serious' || x.impact === 'critical')).toEqual([]);
  });
}
