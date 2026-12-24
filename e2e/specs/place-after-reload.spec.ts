// #772: a reload keeps the reader's place. WebKit restored it on the pre-rendered markup and lost it when the application
// replaced that; a page that loads its content after the start was too short for it in every browser.
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from '../lib/api';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';

/** Low enough for every page here to be longer than the window by more than the place. */
const PLACE = 700;
test.use({ viewport: { width: 1280, height: 600 } });

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Scrolls to the place, reloads and waits for the application and then for the place. */
async function keepsItsPlace(page: Page, ready: () => Promise<unknown>) {
  await ready();
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), PLACE);
  await expect.poll(() => scrollY(page)).toBe(PLACE);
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

  test('of an address with a fragment is its section', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/info#cookies');
    await settle(page);
    await expect(page.locator('#cookies')).toBeInViewport();
    await page.reload();
    await settle(page);
    await expect(page.locator('#cookies')).toBeInViewport();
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
