// @ts-check
/* global document, createImageBitmap, OffscreenCanvas -- used inside page.evaluate (browser context) */
// WebGL smoke check without the Storybook test-runner (pure JS: runs in the Playwright image without native
// binaries): opens the WithModel story of the built Storybook N times and checks that the model was drawn – the
// viewer reports it (data-rendered-model, perf mark `mish:model-rendered`) and the canvas is not one flat colour.
// Reports the GL renderer, so a run on the CI image shows whether WebGL 2 is SwiftShader. Usage:
//   node scripts/webgl-smoke.mjs [runs=5] [base=http://127.0.0.1:6009] [story=with-model]
// (story `with-meshopt-model`: the GLB with Meshopt-compressed geometry, M2-6)
import { chromium } from 'playwright';

const runs = Number(process.argv[2] ?? 5);
const base = process.argv[3] ?? 'http://127.0.0.1:6009';
const story = process.argv[4] ?? 'with-model';
const MIN_DISTINCT_COLOURS = 50;

const browser = await chromium.launch({ channel: 'chromium' });
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
const renderer = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'no WebGL 2';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
});
console.log(`WebGL 2 renderer: ${renderer}`);

let failures = 0;
for (let run = 1; run <= runs; run++) {
  const started = Date.now();
  await page.goto(`${base}/iframe.html?id=viewer-modelviewer--${story}&viewMode=story`);
  try {
    await page.locator('[data-rendered-model]').waitFor({ timeout: 60_000 });
    const mark = await page.evaluate(() => performance.getEntriesByName('mish:model-rendered')[0]?.startTime ?? -1);
    // Only the middle of the canvas, where the fitted model is (the control panel overlaps a corner).
    const box = await page.locator('canvas[role="application"]').boundingBox();
    if (!box) throw new Error('no canvas');
    const clip = { x: box.x + box.width / 4, y: box.y + box.height / 4, width: box.width / 2, height: box.height / 2 };
    const png = (await page.screenshot({ clip })).toString('base64');
    const colours = await page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
      ctx.drawImage(bitmap, 0, 0);
      const px = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const set = new Set();
      for (let i = 0; i < px.length; i += 4) set.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
      return set.size;
    }, png);
    const ok = mark >= 0 && colours >= MIN_DISTINCT_COLOURS;
    if (!ok) failures++;
    console.log(
      `run ${run}: ${ok ? 'ok' : 'FAIL'} – mark at ${Math.round(mark)} ms, ${colours} colours, ${Date.now() - started} ms`,
    );
  } catch (error) {
    failures++;
    console.log(`run ${run}: FAIL – ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
}
await browser.close();
console.log(`${runs - failures}/${runs} runs rendered the model`);
process.exit(failures ? 1 : 0);
