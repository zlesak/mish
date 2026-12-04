// Regenerates the poster of the landing page's stage (#295) from the live viewer: the picture of the model as the viewer
// first draws it (the same camera, so the swap poster -> canvas does not jump), transparent, 640 x 400 stage at 2x.
// Run against the shell's dev server (`pnpm --filter @mish/shell dev`, port 3000) after the model or its view in
// apps/shell/src/landing/stage.ts changed, then convert the PNG (cwebp is in Homebrew's `webp`):
//   node e2e/scripts/capture-stage-poster.ts /tmp/poster.png
//   cwebp -q 88 -alpha_q 95 -m 6 /tmp/poster.png -o apps/shell/public/landing/stage/poster.webp
// It prints where each label's point lands in the 640 x 400 poster, which are the `poster` coordinates of the labels in
// stage.ts. Reduced motion is emulated so the model has not started turning.
import { chromium } from '@playwright/test';

const out = process.argv[2];
if (!out) throw new Error('usage: node e2e/scripts/capture-stage-poster.ts <poster.png>');
const base = process.env['BASE_URL'] ?? 'http://localhost:3000';
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 900 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.route('**/api/summary', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
  await page.goto(base);
  await page.addStyleTag({ content: '[data-stage]{inline-size:640px!important;max-inline-size:640px!important}' });
  await page.waitForSelector('[data-stage="live"]', { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const labels = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-visible]')]
      .filter((label) => !label.closest('svg'))
      .map((label) => ({
        name: label.textContent,
        visible: label.dataset['visible'],
        x: Math.round(parseFloat(label.style.left) * 6.4),
        y: Math.round(parseFloat(label.style.top) * 4),
      })),
  );
  console.table(labels);
  // Only the canvas layer (the second child: poster, canvas, labels, hint) with every page background removed (omitBackground alone keeps the page's own).
  await page.addStyleTag({
    content:
      'html,body,body *{background:transparent!important}[data-stage]::before{display:none!important}[data-stage]>*:not(:nth-child(2)){display:none!important}',
  });
  await page.locator('[data-stage]').screenshot({ path: out, omitBackground: true });
} finally {
  await browser.close();
}
