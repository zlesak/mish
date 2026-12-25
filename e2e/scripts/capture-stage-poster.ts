// Regenerates the posters of the landing page's stage (#295, #611) from the live viewer: the pictures of the schematic femur as
// the viewer first draws it (the same camera, so the swap poster -> canvas does not jump), transparent, one per layout.
// Run against the shell's dev server (`pnpm --filter @mish/shell dev`, port 3000) or a served release (BASE_URL) after
// the model or its view in apps/shell/src/landing changed, then convert the PNGs (cwebp is in Homebrew's `webp`):
//   node e2e/scripts/capture-stage-poster.ts /tmp/poster
//   cwebp -q 82 -alpha_q 90 /tmp/poster-wide.png -o apps/shell/public/landing/stage/poster.webp
//   cwebp -q 82 -alpha_q 90 /tmp/poster-narrow.png -o apps/shell/public/landing/stage/poster-narrow.webp
// It prints where each label's point lands, in percent of the picture: the `labels` of the posters in stage.ts. Reduced
// motion is emulated so the model does not move.
import { chromium } from '@playwright/test';

const out = process.argv[2];
if (!out) throw new Error('usage: node e2e/scripts/capture-stage-poster.ts <prefix of the pictures>');
const base = process.env['BASE_URL'] ?? 'http://localhost:3000';
/** The window that gives the stage the size of the layout's poster (stage.ts POSTER_SIZES). */
const LAYOUTS = [
  { name: 'wide', width: 1440, height: 896, scale: 1 },
  { name: 'narrow', width: 390, height: 900, scale: 2 },
] as const;

const browser = await chromium.launch({ channel: 'chromium' });
try {
  for (const { name, width, height, scale } of LAYOUTS) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      reducedMotion: 'reduce',
      bypassCSP: true,
    });
    const page = await context.newPage();
    await page.goto(base);
    await page.waitForSelector('[data-stage="live"]', { timeout: 30_000 });
    await page.waitForTimeout(1500);
    const canvas = page.locator('[data-stage] canvas');
    const box = (await canvas.boundingBox())!;
    console.log(name, `${box.width} x ${box.height}`);
    console.table(
      await page.locator('[data-stage] [data-callout]:not(svg *)').evaluateAll((all) =>
        all.map((label) => ({
          name: label.textContent,
          x: parseFloat((label as HTMLElement).style.left),
          y: parseFloat((label as HTMLElement).style.top),
        })),
      ),
    );
    // Only the canvas, with every page background removed (omitBackground alone keeps the page's own).
    await page.addStyleTag({
      content:
        '*{visibility:hidden!important;background:transparent!important}*::before{display:none!important}canvas{visibility:visible!important}',
    });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}-${name}.png`, clip: box, omitBackground: true });
    await context.close();
  }
} finally {
  await browser.close();
}
