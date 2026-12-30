// A model in full screen stays there when the window grows over the width where the page's two columns change places
// (64rem), on a model's detail and in the reader of a chapter: the browser's own full screen and its replacement (as on
// an iPhone). The columns change once it is over, and the focus stays on the button of full screen. Nothing of the app
// lies over the replacement, also not in the editor's student preview.
import { expect, test, type Page } from '@playwright/test';
import { disposeReading, readingFixture, type ReadingFixture } from '../lib/chapters';
import { sceneCanvas } from '../lib/scene';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';

const NARROW = { width: 390, height: 844 };
const WIDE = { width: 1280, height: 800 };

let reading: ReadingFixture;
test.beforeAll(async () => {
  reading = await readingFixture();
});
test.afterAll(async () => {
  await disposeReading(reading);
});

const views = [
  { view: 'a model’s detail', path: () => `/models/${readSeed().model}`, user: 'bart' as const, text: 'h1' },
  { view: 'the reader', path: () => `/chapters/${reading.draft.id}`, user: 'alice' as const, text: '#chapter-text' },
];

/** Whether the columns stand beside each other (the scene right of the text) or the scene is on top of it. */
const beside = (page: Page, text: string) =>
  page.evaluate((selector) => {
    const scene = document.querySelector('canvas[role="application"]')!.getBoundingClientRect();
    const words = document.querySelector(selector)!.getBoundingClientRect();
    return scene.left >= words.right;
  }, text);

/** The order of the columns in the document: the visual one. */
const textFirst = (page: Page, text: string) =>
  page.evaluate((selector) => {
    const scene = document.querySelector('canvas[role="application"]')!;
    const words = document.querySelector(selector)!;
    return !!(words.compareDocumentPosition(scene) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, text);

/** The window has its new width and the page has had its turn: two frames, for the media query and what follows it. */
async function resize(page: Page, size: typeof NARROW) {
  await page.setViewportSize(size);
  await page.waitForFunction((width) => window.innerWidth === width, size.width);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/**
 * What of the page lies over the full screen: whatever a grid of points over the window hits outside it. The page around
 * it is inert, which a hit test passes through: it is not while this looks.
 */
const over = (page: Page) =>
  page.evaluate(() => {
    const inert = [...document.querySelectorAll('[inert]')];
    for (const element of inert) element.removeAttribute('inert');
    const hits = new Set<string>();
    for (const x of [0.02, 0.25, 0.5, 0.75, 0.98])
      for (const y of [0.01, 0.25, 0.5, 0.75, 0.99]) {
        const hit = document.elementFromPoint(window.innerWidth * x, window.innerHeight * y);
        if (hit && !hit.closest('[data-fullscreen-root]')) hits.add(`${hit.tagName}.${hit.className} at ${x} ${y}`);
      }
    for (const element of inert) element.setAttribute('inert', '');
    return [...hits];
  });

const covered = [
  { view: 'the reader', path: () => `/chapters/${reading.draft.id}`, user: 'alice' as const },
  { view: 'the student preview', path: () => `/chapters/${reading.draft.id}/edit`, user: 'alice' as const },
  { view: 'a model’s detail', path: () => `/models/${readSeed().model}`, user: 'bart' as const },
];

for (const { view, path, user } of covered)
  test(
    `${view}: nothing of the app lies over the replacement of full screen`,
    { tag: '@cross-browser' },
    async ({ page, context, browserName }) => {
      test.skip(browserName === 'firefox', 'no WebGL 2 in headless Firefox on the runner');
      await useSession(context, user);
      await page.addInitScript(() => {
        for (const key of ['fullscreenEnabled', 'webkitFullscreenEnabled'])
          Object.defineProperty(Document.prototype, key, { get: () => false, configurable: true });
      });
      await page.setViewportSize(WIDE);
      await page.goto(path());
      if (view === 'the student preview')
        await page.getByRole('button', { name: texts.chapters.editor.actions.preview }).click();
      await expect(sceneCanvas(page)).toBeVisible({ timeout: 30_000 });
      const enter = page.getByRole('button', { name: catalogText('viewer:controls.fullscreen'), exact: true });
      const full = page.locator('[data-fullscreen-root][data-fullscreen]');
      const exit = full.getByRole('button', { name: catalogText('viewer:controls.exitFullscreen'), exact: true });
      // A phone held both ways, a tablet upright and a computer.
      for (const size of [NARROW, { width: 844, height: 390 }, { width: 800, height: 900 }, WIDE]) {
        await resize(page, size);
        // By keyboard: a pointer's click may scroll the page to the button first.
        await enter.focus();
        const at = await page.evaluate(() => window.scrollY);
        await page.keyboard.press('Enter');
        await expect(full).toHaveAttribute('data-fullscreen', 'fallback');
        await expect.poll(() => over(page), { message: `${size.width}x${size.height}` }).toEqual([]);
        await exit.focus();
        await page.keyboard.press('Enter');
        await expect(full).toHaveCount(0);
        expect(await page.evaluate(() => window.scrollY)).toBe(at);
      }
    },
  );

for (const { view, path, user, text } of views)
  for (const native of [true, false])
    test(
      `${view}: ${native ? 'the browser’s own' : 'the replacement of'} full screen lasts over the width`,
      { tag: '@cross-browser' },
      async ({ page, context, browserName }) => {
        test.skip(browserName === 'firefox', 'no WebGL 2 in headless Firefox on the runner');
        await useSession(context, user);
        if (!native)
          await page.addInitScript(() => {
            for (const key of ['fullscreenEnabled', 'webkitFullscreenEnabled'])
              Object.defineProperty(Document.prototype, key, { get: () => false, configurable: true });
          });
        await page.setViewportSize(NARROW);
        await page.goto(path());
        await expect(sceneCanvas(page)).toBeVisible({ timeout: 30_000 });
        const enter = page.getByRole('button', { name: catalogText('viewer:controls.fullscreen'), exact: true });
        const full = page.locator('[data-fullscreen-root][data-fullscreen]');
        const exit = full.getByRole('button', { name: catalogText('viewer:controls.exitFullscreen'), exact: true });

        for (const [from, to] of [
          [NARROW, WIDE],
          [WIDE, NARROW],
        ] as const) {
          await resize(page, from);
          await expect.poll(() => textFirst(page, text)).toBe(from === WIDE);
          await enter.click();
          await expect(full).toHaveAttribute('data-fullscreen', native ? 'native' : 'fallback');
          await resize(page, to);
          await expect(exit).toBeVisible();
          // The columns are not moved under the full screen.
          expect(await textFirst(page, text)).toBe(from === WIDE);
          await expect(full).toHaveAttribute('data-fullscreen', native ? 'native' : 'fallback');
          await exit.focus();
          await page.keyboard.press('Enter');
          await expect(full).toHaveCount(0);
          await expect.poll(() => textFirst(page, text)).toBe(to === WIDE);
          expect(await beside(page, text)).toBe(to === WIDE);
          await expect(enter).toBeFocused();
          await expect(page.locator('[inert]:not([data-scene-overlay])')).toHaveCount(0);
        }
      },
    );
