// #772: a reload keeps the reader's place. WebKit restored it on the pre-rendered markup and lost it when the application
// replaced that; a page that loads its content after the start was too short for it in every browser.
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';

/** Low enough for every page here to be longer than the window by more than the place. */
const PLACE = 700;
test.use({ viewport: { width: 1280, height: 600 } });

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Two frames: whatever puts a place back does it a frame after the page is there. */
const painted = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const scrollToPlace = async (page: Page, top = PLACE) => {
  await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), top);
  await expect.poll(() => scrollY(page)).toBe(top);
};

/** Scrolls to the place, reloads and waits for the application and then for the place. */
async function keepsItsPlace(page: Page, ready: () => Promise<unknown>) {
  await ready();
  await scrollToPlace(page);
  await page.reload();
  await ready();
  await expect.poll(() => scrollY(page)).toBe(PLACE);
}

test.describe('#772: the place on the page after a reload', () => {
  for (const [name, path] of [
    ['the landing page', '/'],
    ['the information page', '/info'],
  ] as const) {
    test(`is kept on ${name}`, { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
      await page.goto(path);
      await keepsItsPlace(page, () => settle(page));
    });
  }

  test('is the top again once the page was left there', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info');
    await keepsItsPlace(page, () => settle(page));
    await scrollToPlace(page, 0);
    await page.reload();
    await settle(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });

  test(
    'is left to a reader who scrolled before it started',
    { tag: ['@shell', '@cross-browser'] },
    async ({ page }) => {
      await page.goto('/');
      await settle(page);
      await scrollToPlace(page);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(/\.js$/, async (route) => {
        if (!route.request().url().includes('page-init')) await held;
        await route.continue();
      });
      await page.reload({ waitUntil: 'commit' });
      // The pre-rendered page, long enough to scroll in.
      await expect(page.locator('footer')).toBeVisible();
      await scrollToPlace(page, 250);
      release();
      await settle(page);
      await painted(page);
      // WebKit takes the reader to the top when the application replaces the pre-rendered markup.
      expect(await scrollY(page)).toBeLessThanOrEqual(250);
    },
  );

  test('does not follow the reader to the next page', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info');
    await keepsItsPlace(page, () => settle(page));
    await page.locator('header a[href="/"]').evaluate((link: HTMLElement) => link.click());
    await expect(page).toHaveURL('/');
    await settle(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });

  test('is kept for each page of the history', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    // Another document, another page of the application left scrolled and reloaded, and back.
    await page.goto('about:blank');
    await page.goto('/');
    await keepsItsPlace(page, () => settle(page));
    await page.goBack();
    await page.goBack();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('of an address with a fragment is its section', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info#cookies');
    await settle(page);
    await expect(page.locator('#cookies')).toBeInViewport();
    await page.reload();
    await settle(page);
    await expect(page.locator('#cookies')).toBeInViewport();
  });
});

/** A link of the application followed to `path` without a press, which the page would take for the reader's. */
async function follow(page: Page, path: string) {
  await page
    .locator(`a[href="${path}"]`)
    .first()
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(path);
  await settle(page);
}

/** Holds back every script asked for from now on, but the one of the head; returns what lets them go. */
async function holdScripts(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.js$/, async (route) => {
    if (!route.request().url().includes('page-init')) await held;
    await route.continue();
  });
  return release;
}

/** Holds back the part of the information page alone, the one that carries its texts' keys. */
async function holdInfoPage(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/static\/js\/async\//, async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes('info.accessibilityText')) await held;
    await route.fulfill({ response });
  });
  return release;
}
/** A link followed while its page is not there yet: nothing to settle on. */
async function followHeld(page: Page, path: string) {
  await page
    .locator(`a[href="${path}"]`)
    .first()
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(path);
}
/** Back or Forward to `path`, without waiting for a page that may not be there. */
async function step(page: Page, direction: 'back' | 'forward', path: string) {
  await page.evaluate((to) => window.history[to](), direction);
  await expect(page).toHaveURL(path);
}

// What is scrolled while a page is on its way is the page before it, or the loading page: neither is noted for it.
test.describe('#791: a page that is not on the screen yet', () => {
  const tag = ['@shell', '@cross-browser'];

  for (const [name, second] of [
    ['Back and Forward during the wait', undefined],
    ['a second link during the wait', '/help'],
  ] as const) {
    test(`opens at its top after ${name}`, { tag }, async ({ page }) => {
      await page.goto('/');
      await settle(page);
      await scrollToPlace(page);
      const release = await holdInfoPage(page);
      await followHeld(page, '/info');
      if (second) {
        await followHeld(page, second);
        await settle(page);
        release();
        await step(page, 'back', '/info');
      } else {
        await step(page, 'back', '/');
        release();
        await settle(page);
        await step(page, 'forward', '/info');
      }
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('shell:info.title'));
      await settle(page);
      await painted(page);
      expect(await scrollY(page)).toBe(0);
    });
  }

  test('keeps its place over a key pressed before a step away from a reload', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await follow(page, '/info');
    await scrollToPlace(page);
    const release = await holdInfoPage(page);
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await page.keyboard.press('Alt');
    await step(page, 'back', '/');
    release();
    await settle(page);
    await step(page, 'forward', '/info');
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('keeps its place over a key pressed before a step away from its loading page', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    const release = await holdInfoPage(page);
    await step(page, 'back', '/info');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await page.keyboard.press('Alt');
    await step(page, 'forward', '/');
    await step(page, 'back', '/info');
    release();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });
});

// The information page is a part of its own: after a reload elsewhere it is not there yet when a step leads back to it.
test.describe('#791: the place on the page over Back and Forward', () => {
  const tag = ['@shell', '@cross-browser'];

  test('is kept by Back and Forward right after a reload', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await follow(page, '/info');
    await scrollToPlace(page);
    await page.reload();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await settle(page);
    await page.goForward();
    await expect(page).toHaveURL('/info');
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is kept by Back over a reload', { tag }, async ({ page }) => {
    await page.goto('/info');
    await settle(page);
    await scrollToPlace(page);
    await follow(page, '/');
    await page.reload();
    await settle(page);
    await page.goBack();
    await expect(page).toHaveURL('/info');
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is not put on the loading page, and is there once the page is', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await follow(page, '/info');
    await scrollToPlace(page);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await page.reload();
    await settle(page);
    const release = await holdScripts(page);
    await page.goForward();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.remote.loading);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
    release();
    await settle(page);
    await expect.poll(() => scrollY(page)).toBe(PLACE);
  });

  test('is left to a reader who pressed a key before the page started', { tag }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    await scrollToPlace(page);
    const release = await holdScripts(page);
    await page.reload({ waitUntil: 'commit' });
    await expect(page.locator('footer')).toBeVisible();
    await page.keyboard.press('Shift');
    release();
    await settle(page);
    await painted(page);
    expect(await scrollY(page)).toBe(0);
  });
});

test.describe('#772: the place in a long chapter after a reload', () => {
  let alice: APIRequestContext;
  let chapter: { id: string; version: number };

  test.beforeAll(async () => {
    alice = await apiAs('alice');
    const modelId = readSeed().model;
    if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
    const blocks = Array.from({ length: 40 }, (_, i) => ({
      id: `odstavec${i}`,
      type: 'paragraph',
      data: { text: 'Stehenní kost je nejdelší kost těla. '.repeat(6) },
    }));
    chapter = await createChapterViaApi(alice, {
      name: `Dlouhá kapitola ${randomUUID().slice(0, 8)} (e2e)`,
      modelId,
      blocks,
    });
  });

  test.afterAll(async () => {
    try {
      if (chapter) await deleteChapterViaApi(alice, chapter);
    } finally {
      await alice.dispose();
    }
  });

  test('is kept', { tag: ['@shell', '@stack', '@cross-browser'] }, async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(`/chapters/${chapter.id}`);
    await keepsItsPlace(page, async () => {
      await expect(page.locator('#chapter-text')).toBeVisible();
      await settle(page);
    });
  });
});
