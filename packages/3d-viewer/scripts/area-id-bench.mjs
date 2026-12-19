// @ts-check
/* global document */
// #453: the cost of the area-ID pass in a real browser, against the built Storybook (bounded: it ends on its own).
//
// 1. The `Viewer/AreaIdPassCost` story: a 200 000-triangle sphere, canvases of 400 × 300, 1280 × 720 and 1920 × 1080,
//    each at full size and scaled down to MAX_PASS_PIXELS – median and worst of 12 runs, split into draw, read back and
//    analysis.
// 2. The viewer itself (the `AreaCalloutsDotInside` story) in windows of three sizes: the callouts on, the model turned
//    a few times, and the `mish:area-id-pass` measures the pass leaves behind.
//
// Usage: node scripts/area-id-bench.mjs [base=http://127.0.0.1:6009] [--swiftshader]
// (`--swiftshader`: Chromium's software WebGL, as on a CI runner without a GPU.)
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:6009';
const swiftshader = args.includes('--swiftshader');

const browser = await chromium.launch({
  channel: 'chromium',
  args: swiftshader ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${base}/iframe.html?id=viewer-areaidpasscost--cost&viewMode=story`);
  const text = await page.locator('[data-bench-result]').textContent({ timeout: 180_000 });
  const result = JSON.parse(text ?? '{}');
  if (result.error) throw new Error(result.error);
  console.log(`WebGL renderer: ${result.renderer}`);
  console.log('canvas     image       median  max     draw   read   analyse  areas');
  for (const r of result.rows)
    console.log(
      [
        r.canvas.padEnd(10),
        r.image.padEnd(11),
        `${r.median.toFixed(1)}`.padStart(6),
        `${r.max.toFixed(1)}`.padStart(6),
        `${r.draw.toFixed(1)}`.padStart(6),
        `${r.read.toFixed(1)}`.padStart(6),
        `${r.analyse.toFixed(1)}`.padStart(8),
        `${r.areas}`.padStart(6),
      ].join(' '),
    );

  console.log('\nIn the viewer (AreaCalloutsDotInside, the 1 024-triangle fixture sphere):');
  for (const viewport of [
    { width: 480, height: 520 },
    { width: 1280, height: 900 },
    { width: 1920, height: 1200 },
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => globalThis.localStorage.setItem('mish.viewer.callouts', '1'));
    await page.goto(`${base}/iframe.html?id=viewer-modelviewer--area-callouts-dot-inside&viewMode=story`);
    const settled = () =>
      page.waitForFunction(
        () => document.querySelector('[data-testid="area-callouts"]')?.getAttribute('data-settled') === 'true',
        null,
        { timeout: 30_000 },
      );
    await settled();
    const canvas = page.locator('canvas[role="application"]');
    for (const key of ['p', 'b', 'z', 'h', 'r']) {
      await canvas.focus();
      await page.keyboard.press(key);
      await page.waitForTimeout(150);
      await settled();
    }
    const { size, passes } = await page.evaluate(() => {
      const c = /** @type {HTMLCanvasElement} */ (document.querySelector('canvas[role="application"]'));
      return {
        size: `${c.clientWidth}×${c.clientHeight}`,
        passes: performance.getEntriesByName('mish:area-id-pass').map((e) => e.duration),
      };
    });
    const sorted = [...passes].sort((a, b) => a - b);
    console.log(
      `window ${viewport.width}×${viewport.height}, canvas ${size}: ${passes.length} passes, median ${sorted[Math.floor(sorted.length / 2)]?.toFixed(1)} ms, max ${sorted.at(-1)?.toFixed(1)} ms`,
    );
  }
} finally {
  await browser.close();
}
