// The reader's layout on the compose stack (#247, #249, #255): the model beside a long text from 75rem (no empty half
// of the page), the progress bar switching subchapters without moving the page, "Předchozí / Další" floating at the
// bottom once the bar is scrolled away and resting under the text (wide) or under the model (narrow), both links in
// one row at 320 px, light and dark. bart reads a long published chapter of alice's made for this spec.
import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiAs, deleteChapterViaApi } from '../lib/api';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { useSession } from '../lib/session';
import { expectScrollTopClear } from '../lib/scroll-top';
import { catalogText } from '../lib/texts';

const TITLES = ['Dlouhá první', 'Dlouhá druhá', 'Krátká třetí'] as const;
const IDS = ['d1', 'd2', 'd3'] as const;
const sentence =
  'Koncový mozek tvoří dvě hemisféry spojené svazky vláken; každá má kůru, bílou hmotu a bazální ganglia uvnitř. ';
let chapter: { id: string; version: number };

test.beforeAll(async () => {
  const { model } = readSeed();
  if (!model) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const api = await apiAs('alice');
  try {
    // Subchapters 1 and 2 are several screens long (the model would be far below the text in one column).
    const blocks = TITLES.flatMap((title, i) => [
      { id: IDS[i], type: 'header', data: { text: title, level: 1 } },
      ...Array.from({ length: i < 2 ? 14 : 1 }, (_, n) => ({
        id: `${IDS[i]}p${n}`,
        type: 'paragraph',
        data: { text: sentence.repeat(6) },
      })),
    ]);
    const created = await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { name: `Dlouhá kapitola (e2e) ${process.pid}-${Date.now()}`, content: { blocks }, mainModelId: model },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { id, version } = (await created.json()) as { id: string; version: number };
    const published = await api.post(`/api/chapters/${id}/publish`, { data: { version } });
    expect(published.ok(), await published.text()).toBe(true);
    chapter = { id, version: ((await published.json()) as { chapter: { version: number } }).chapter.version };
  } finally {
    await api.dispose();
  }
});
test.afterAll(async () => {
  if (!chapter) return;
  const api = await apiAs('alice');
  try {
    await deleteChapterViaApi(api, chapter);
  } finally {
    await api.dispose();
  }
});
test.beforeEach(async ({ context }) => {
  await useSession(context, 'bart');
});

const nav = (page: Page) => page.getByRole('navigation', { name: catalogText('chapters:reader.nav.label') });
const text = (page: Page) => page.locator('#text-kapitoly');
const model = (page: Page) => page.getByRole('region', { name: /^Model/ });
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function open(page: Page, step = 1) {
  await page.goto(`/chapters/${chapter.id}?podkapitola=${IDS[step - 1]}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 2, name: TITLES[step - 1] })).toBeVisible();
}

test.describe('wide (1280 px)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test(
    '#247: the model is beside the long text, at the top of the screen (no empty half of the page)',
    {
      tag: ['@chapters', '@stack'],
    },
    async ({ page }) => {
      await open(page);
      const article = await box(text(page));
      const scene = await box(model(page));
      expect(scene.x).toBeGreaterThanOrEqual(article.x + article.width);
      expect(scene.y).toBeLessThan(800);
      // Scrolled half-way through the text, the model is still on screen (sticky).
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 3));
      const later = await box(model(page));
      expect(later.y).toBeGreaterThanOrEqual(0);
      expect(later.y).toBeLessThan(800);
    },
  );

  test(
    '#249: a segment of the progress bar switches the subchapter without scrolling; the heading has the focus',
    {
      tag: ['@chapters', '@stack'],
    },
    async ({ page }) => {
      await open(page);
      await page.evaluate(() => window.scrollTo(0, 60));
      const before = await page.evaluate(() => window.scrollY);
      await page
        .getByRole('navigation', { name: /^Podkapitoly: / })
        .getByRole('button', { name: `2. ${TITLES[1]}` })
        .click();
      await expect.poll(() => new URL(page.url()).searchParams.get('podkapitola')).toBe('d2');
      await expect(page.getByRole('heading', { level: 2, name: TITLES[1] })).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(before);
    },
  );

  test(
    '#249: the bar floats at the bottom once the progress bar is gone and rests under the text column at its end',
    {
      tag: ['@chapters', '@stack'],
    },
    async ({ page }) => {
      await open(page);
      await expect(nav(page)).not.toHaveAttribute('data-floating', '');
      await page.evaluate(() => window.scrollTo(0, 1200));
      await expect(nav(page)).toHaveAttribute('data-floating', '');
      const floating = await box(nav(page));
      // The cookie bar (#245) is fixed at the bottom of a fresh visit: the bar rests above it, never over it, with the
      // bar's own gap. After "Rozumím" it sits at the bottom edge of the window.
      const cookies = page.getByRole('region', { name: catalogText('shell:cookies.label') });
      await expect(cookies).toBeVisible();
      const bar = await box(cookies);
      expect(floating.y + floating.height).toBeLessThanOrEqual(bar.y);
      expect(floating.y + floating.height).toBeGreaterThan(bar.y - 40);
      await cookies.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
      await expect(cookies).toHaveCount(0);
      const resting = await box(nav(page));
      expect(resting.y + resting.height).toBeLessThanOrEqual(800);
      expect(resting.y + resting.height).toBeGreaterThan(700);
      // At the end it sits under the text, never over it, and never over the model column.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const article = await box(text(page));
      const atEnd = await box(nav(page));
      expect(atEnd.y).toBeGreaterThanOrEqual(article.y + article.height);
      expect(atEnd.x + atEnd.width).toBeLessThanOrEqual((await box(model(page))).x);
    },
  );
});

for (const scheme of ['light', 'dark'] as const)
  test.describe(`narrow (320 px, ${scheme})`, () => {
    test.use({ viewport: { width: 320, height: 640 }, colorScheme: scheme });

    test(
      `#249, #255: not over the model; at the end under it; both links in one row; no horizontal scroll (${scheme})`,
      {
        tag: ['@chapters', '@stack'],
      },
      async ({ page }) => {
        await open(page, 2);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBe(0);
        await page.evaluate(() => window.scrollTo(0, 1500));
        await expect(nav(page)).toHaveAttribute('data-floating', '');
        const links = nav(page).getByRole('link');
        await expect(links).toHaveCount(2);
        const [prev, next] = [await box(links.nth(0)), await box(links.nth(1))];
        expect(Math.abs(prev.y - next.y)).toBeLessThan(1); // #255: same row, same height
        expect(Math.abs(prev.height - next.height)).toBeLessThan(1);
        // The model on screen: the bar does not float over it.
        await model(page).scrollIntoViewIfNeeded();
        await expect(nav(page)).not.toHaveAttribute('data-floating', '');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const scene = await box(model(page));
        expect((await box(nav(page))).y).toBeGreaterThanOrEqual(scene.y + scene.height);
      },
    );
  });

// #288: "Nahoru" (the footer link on narrow screens, the gutter button on wide ones) never covers the "Další
// podkapitola" card or the model.
for (const width of [320, 393, 1280])
  test.describe(`"Nahoru" in the reader (${width} px)`, () => {
    test.use({ viewport: { width, height: 800 } });

    test(
      `#288: does not overlap the next-subchapter card or the model (${width} px)`,
      { tag: ['@chapters', '@stack'] },
      async ({ page }) => {
        await open(page, 1);
        await expectScrollTopClear(page, [nav(page), model(page)]);
      },
    );
  });
