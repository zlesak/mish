// The reader's layout on the compose stack (#247, #249, #255): the model beside a long text from 75rem (no empty half
// of the page), the progress bar switching subchapters without moving the page, "Předchozí / Další" floating at the
// bottom once the bar is scrolled away and resting under the text (wide) or under the model (narrow), both links in
// one row at 320 px, light and dark. bart reads a long published chapter of alice's made for this spec.
// #392: in one column (200 % zoom) Tab follows the visual order (text, model, "Další podkapitola"), and a Tab that
// jumps the page past the subchapter's end counts it as read; a chapter of the spec's own, so no other test sees its
// progress.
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
const text = (page: Page) => page.locator('#chapter-text');
const model = (page: Page) => page.getByRole('region', { name: /^Model/ });
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function open(page: Page, step = 1) {
  await page.goto(`/chapters/${chapter.id}?subchapter=${IDS[step - 1]}`);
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
      await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe('d2');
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

// #392: Chromium at 200 % zoom of a 1366 × 900 window (683 × 450 CSS px): one column, the model under a short text.
test.describe('one column at 200 % zoom (683 × 450)', () => {
  test.use({ viewport: { width: 683, height: 450 } });
  const SHORT = { ids: ['k1', 'k2'], titles: ['Krátká s odkazem', 'Krátká druhá'], link: 'výpis kapitol' } as const;
  let short: { id: string; version: number };

  test.beforeAll(async () => {
    const { model } = readSeed();
    if (!model) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
    const api = await apiAs('alice');
    try {
      // k1: the link at the top, then text that puts the subchapter's end below the first screen (as in the issue).
      const blocks = SHORT.ids.flatMap((id, i) => [
        { id, type: 'header', data: { text: SHORT.titles[i], level: 1 } },
        ...(i === 0
          ? [
              {
                id: 'k1p',
                type: 'paragraph',
                data: { text: `Text s odkazem na <a href="/chapters">${SHORT.link}</a>.` },
              },
              { id: 'k1q', type: 'paragraph', data: { text: sentence.repeat(6) } },
              { id: 'k1r', type: 'paragraph', data: { text: sentence.repeat(6) } },
            ]
          : [{ id: `${id}p`, type: 'paragraph', data: { text: 'Druhá krátká podkapitola.' } }]),
      ]);
      const created = await api.post('/api/chapters', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name: `Krátká kapitola (e2e #392) ${process.pid}-${Date.now()}`,
          content: { blocks },
          mainModelId: model,
        },
      });
      expect(created.ok(), await created.text()).toBe(true);
      const { id, version } = (await created.json()) as { id: string; version: number };
      const published = await api.post(`/api/chapters/${id}/publish`, { data: { version } });
      expect(published.ok(), await published.text()).toBe(true);
      short = { id, version: ((await published.json()) as { chapter: { version: number } }).chapter.version };
    } finally {
      await api.dispose();
    }
  });
  test.afterAll(async () => {
    if (!short) return;
    const api = await apiAs('alice');
    try {
      await deleteChapterViaApi(api, short);
    } finally {
      await api.dispose();
    }
  });

  /** Presses Tab until `target` has the focus (a keyboard user's path, not a programmatic focus). */
  async function tabTo(page: Page, target: Locator, max = 60) {
    for (let i = 0; i < max; i++) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab never reached ${target}`);
  }
  const focusIn = (locator: Locator) => locator.evaluate((el) => el.contains(document.activeElement));

  test(
    '#392: Tab from the last text link goes to the model, not to "Další podkapitola"; the subchapter counts as read',
    { tag: ['@chapters', '@stack'] },
    async ({ page }) => {
      await page.goto(`/chapters/${short.id}?subchapter=${SHORT.ids[0]}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 2, name: SHORT.titles[0] })).toBeVisible();
      // The scene is there (its canvas is the model's first keyboard stop), one column: the model under the text.
      const scene = model(page).getByRole('application', { name: new RegExp(`^${catalogText('viewer:scene.label')}`) });
      await expect(scene).toBeVisible();
      expect((await box(model(page))).y).toBeGreaterThan((await box(text(page))).y);
      const next = nav(page).getByRole('link', { name: new RegExp(catalogText('chapters:reader.nav.next')) });
      // The reading order is the visual one: text, model, bar.
      expect(
        await page.evaluate(
          ([a, b, c]) =>
            Boolean(
              a!.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING &&
              b!.compareDocumentPosition(c!) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          [
            await text(page).elementHandle(),
            await model(page).elementHandle(),
            await nav(page).elementHandle(),
          ] as const,
        ),
      ).toBe(true);

      await tabTo(page, text(page).getByRole('link', { name: SHORT.link }));
      // The end of the subchapter is still below the screen: nothing is read yet (the keyboard is what reaches it).
      const end = page.locator('[data-step-end="0"]');
      expect(await end.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(page.viewportSize()!.height);
      const count = (read: number) =>
        catalogText('chapters:reader.progress.count')
          .replace('{read, number}', String(read))
          .replace('{total, number}', '2');
      await expect(page.getByText(count(0))).toBeAttached();
      await page.keyboard.press('Tab');
      expect(await focusIn(model(page)), 'Tab after the text lands in the model').toBe(true);
      expect(await focusIn(nav(page))).toBe(false);
      // CH-030: the page jumped past the end (the tall model is centred), which counts as reaching it.
      await expect(page.getByText(count(1))).toBeAttached();
      // On through the model to "Další podkapitola", and on to the next subchapter.
      await tabTo(page, next);
      await page.keyboard.press('Enter');
      await expect.poll(() => new URL(page.url()).searchParams.get('subchapter')).toBe(SHORT.ids[1]);
      await expect(page.getByRole('heading', { level: 2, name: SHORT.titles[1] })).toBeVisible();

      // CH-030: the subchapter gone through by keyboard is read (the writes go out at most once per 10 s, R56).
      const api = await apiAs('bart');
      try {
        await expect
          .poll(
            async () => {
              const response = await api.get(`/api/chapters/${short.id}/reading-progress`);
              return ((await response.json()) as { readSubchapterIds: string[] }).readSubchapterIds;
            },
            { timeout: 60_000, intervals: [1000] },
          )
          .toContain(SHORT.ids[0]);
      } finally {
        await api.dispose();
      }
    },
  );
});
