// The reader's layout on the compose stack (#247, #249, #255, #613): the model beside a long text from 64rem, narrower
// on top of it and kept there, the progress bar switching subchapters without moving the page, "Předchozí / Další"
// floating at the bottom once the bar is out of sight and resting under the text, both links in one row at 320 px, light
// and dark. bart reads a long published chapter of alice's made for this spec.
// #392: in one column (200 % zoom) Tab follows the visual order (model, text, "Další podkapitola"), and a jump of the
// keyboard past the subchapter's end counts it as read; a chapter of the spec's own, so no other test sees its
// progress.
import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiAs, deleteChapterViaApi } from '../lib/api';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';
import { settle } from '../lib/routes';
import { readSeed } from '../lib/seed';
import { SEED_AREA, SEED_AREA_LINK_TEXT } from '../lib/seed-chapter';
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
    const served = await api.get(`/api/models/${model}`);
    expect(served.ok(), await served.text()).toBe(true);
    const texture = ((await served.json()) as { otherTextures: TextureWithAreas[] }).otherTextures[0]!;
    const term =
      `<mark class="texture-link" data-model-id="${model}" data-texture-id="${texture.id}" ` +
      `data-area-id="${areaIdIn(texture, SEED_AREA.color)}">${SEED_AREA_LINK_TEXT}</mark>`;
    // Subchapters 1 and 2 are several screens long (the model would be far below the text in one column).
    const blocks = TITLES.flatMap((title, i) => [
      { id: IDS[i], type: 'header', data: { text: title, level: 1 } },
      ...Array.from({ length: i < 2 ? 14 : 1 }, (_, n) => ({
        id: `${IDS[i]}p${n}`,
        type: 'paragraph',
        // One term in the middle of subchapter 2.
        data: { text: (i === 1 && n === 7 ? `Zde je ${term}. ` : '') + sentence.repeat(6) },
      })),
    ]);
    const created = await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { name: `Dlouhá kapitola (e2e) ${process.pid}-${Date.now()}`, content: { blocks }, mainModelId: model },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { id, version } = (await created.json()) as { id: string; version: number };
    const published = await api.post(`/api/chapters/${id}/publish`, {
      data: { version, access: { audience: 'all-authenticated' } },
    });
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
      // At the end of the page it sits under the text, never over it, and never over the model column. (Only scrolled to
      // the text's last line it still floats over it, as anywhere in the middle of the text.)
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
      `#249, #255, #613: the model stays on top, the bar never over it; both links in one row; no horizontal scroll (${scheme})`,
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
        // The model is kept on screen above the text, and the bar floats below it.
        const scene = await box(model(page));
        expect(scene.y).toBeGreaterThanOrEqual(0);
        // 40 % of the window, more where the rows of the viewer need it, never much more than half of it.
        expect(scene.height).toBeLessThanOrEqual(640 * 0.55);
        expect((await box(nav(page))).y).toBeGreaterThanOrEqual(scene.y + scene.height);
      },
    );
  });

// #613: the contents panel lies over the page, so it closes as soon as the keyboard is elsewhere.
for (const width of [320, 390, 1280])
  test.describe(`the contents panel and the keyboard (${width} px)`, () => {
    test.use({ viewport: { width, height: 844 } });

    test(
      `Shift+Tab out of the panel closes it, Escape closes it too (${width} px)`,
      { tag: ['@chapters', '@stack', '@cross-browser'] },
      async ({ page }) => {
        await open(page);
        const toggle = page.getByRole('button', { name: catalogText('chapters:reader.toc.open') });
        await toggle.click();
        await page.keyboard.press('Shift+Tab');
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await toggle.click();
        await page.keyboard.press('Escape');
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(toggle).toBeFocused();
      },
    );
  });

// #613: no state of the scene's size stays where nothing offers the way out of it.
test.describe('the size of the scene across widths', () => {
  test.use({ viewport: { width: 768, height: 1024 } });
  const button = (page: Page, key: string) => page.getByRole('button', { name: catalogText(`chapters:${key}`) });

  test('the header stays and the model sticks under it', { tag: ['@chapters', '@stack'] }, async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo(0, 600));
    const header = page.getByRole('banner');
    await expect.poll(async () => (await box(header)).y).toBe(0);
    const { height } = await box(header);
    await expect.poll(async () => Math.abs((await box(model(page))).y - height)).toBeLessThanOrEqual(1);
  });

  test('collapsed, then wider: the model is shown', { tag: ['@chapters', '@stack'] }, async ({ page }) => {
    await open(page);
    await button(page, 'reader.model.collapse').click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(button(page, 'reader.chapterText.hide')).toBeVisible();
    await expect(model(page).locator('canvas, [data-viewer-state]').first()).toBeVisible();
  });

  /** The top of the scene after the text was scrolled: at the top of the window while it sticks, far above it if not. */
  const topWhenScrolled = async (page: Page) => {
    await page.evaluate(() => window.scrollTo(0, 900));
    return (await box(model(page))).y;
  };

  /** Only a scene sticks; without WebGL 2 (headless Firefox in CI) what stands for it lies on the page. */
  const skipWithoutScene = async (page: Page) => {
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, 'no WebGL 2 here: no scene to stick');
  };

  test(
    'the height of a phone changing with its toolbar keeps the model stuck',
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 640 });
      await open(page);
      await skipWithoutScene(page);
      await expect.poll(() => topWhenScrolled(page)).toBeGreaterThanOrEqual(0);
      for (const height of [580, 520, 580, 640]) {
        await page.setViewportSize({ width: 390, height });
        await expect(model(page)).toHaveCSS('position', 'sticky');
        expect(await topWhenScrolled(page)).toBeGreaterThanOrEqual(0);
      }
    },
  );

  test(
    'a turned window decides again, also with a panel of the viewer opened',
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      // Too low for a stuck model: it scrolls away with the page.
      await page.setViewportSize({ width: 390, height: 560 });
      await open(page);
      await skipWithoutScene(page);
      await expect(model(page)).toHaveCSS('position', 'relative');
      await model(page).getByRole('button', { expanded: false }).last().click();
      await expect(model(page).locator('button[aria-expanded="true"]')).not.toHaveCount(0);
      for (const [width, height, position] of [
        [768, 1024, 'sticky'],
        [1024, 768, 'sticky'],
        [768, 1024, 'sticky'],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expect(model(page)).toHaveCSS('position', position);
        await expect.poll(() => topWhenScrolled(page)).toBeGreaterThanOrEqual(0);
      }
    },
  );

  test(
    'without WebGL 2 nothing sticks: the notice of the model scrolls with the text',
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.addInitScript(() => {
        const real = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, ...args: unknown[]) => unknown;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
          return args[0] === 'webgl2' ? null : real.apply(this, args);
        } as typeof HTMLCanvasElement.prototype.getContext;
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page);
      await expect(model(page).locator('[data-viewer-state]')).toHaveAttribute('data-viewer-state', 'fallback', {
        timeout: 30_000,
      });
      await expect(model(page)).toHaveCSS('position', 'static');
      expect(await topWhenScrolled(page)).toBeLessThan(0);
    },
  );

  test(
    'on a phone the bar at the end of the text never lies on a button of the model',
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, 2);
      await skipWithoutScene(page);
      await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
      /** Buttons of the model that the bar takes the click of. */
      const covered = () =>
        model(page).evaluate((scene) =>
          [...scene.querySelectorAll('button')]
            .filter((button) => {
              const at = button.getBoundingClientRect();
              const y = at.top + at.height / 2;
              if (!button.checkVisibility() || y < 0 || y > window.innerHeight) return false;
              return !!document.elementFromPoint(at.left + at.width / 2, y)?.closest('nav:not(header nav)');
            })
            .map((button) => button.getAttribute('aria-label') ?? button.textContent),
        );
      const end = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      // Downwards: scrolling back up takes the bar away (#858).
      for (let y = end - 1200; y <= end; y += 40) {
        await page.evaluate((top) => window.scrollTo(0, top), y);
        expect(await covered(), `scrolled to ${y}`).toEqual([]);
      }
    },
  );

  test(
    'each hit of the search comes out from under the model and the bar',
    { tag: ['@chapters', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 640 });
      await open(page);
      const highlights = await page.evaluate(() => 'highlights' in CSS);
      test.skip(!highlights, 'no CSS Custom Highlight API here: the current hit cannot be found');
      await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
      await page.getByRole('button', { name: catalogText('chapters:reader.toc.open') }).click();
      await page.getByRole('searchbox', { name: catalogText('chapters:reader.search.label') }).fill('vláken');
      /** Whether the middle of the current hit is what a click there would reach. */
      const inSight = () =>
        page.evaluate(() => {
          const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
          const [hit] = registry.get('mish-chapter-search-current') ?? [];
          if (!hit) return false;
          const at = hit.getBoundingClientRect();
          const holder = hit.startContainer.parentElement!;
          return holder.contains(document.elementFromPoint(at.left + 2, at.top + at.height / 2));
        });
      for (let i = 0; i < 8; i++) {
        await page.getByRole('button', { name: catalogText('chapters:reader.search.next') }).click();
        await expect.poll(inSight, `hit ${i + 1}`).toBe(true);
      }
    },
  );

  test(
    'enlarged, then a phone: the text is back and the model sticks',
    { tag: ['@chapters', '@stack'] },
    async ({ page }) => {
      await open(page);
      await button(page, 'reader.model.enlarge').click();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(text(page)).toBeVisible();
      await expect(model(page)).toHaveCSS('position', 'sticky');
    },
  );
});

// A tap does not focus the term in every engine (WebKit): the line being read stays all the same.
for (const [width, height] of [
  [390, 844],
  [768, 1024],
] as const)
  test.describe(`a term of a collapsed model (${width} × ${height})`, () => {
    test.use({ viewport: { width, height } });

    test(
      `#858: a term brings the model back and the line stays (${width} px)`,
      { tag: ['@chapters', '@stack', '@cross-browser'] },
      async ({ page }) => {
        await open(page, 2);
        const webgl2 = await page.evaluate(() => document.createElement('canvas').getContext('webgl2') !== null);
        test.skip(!webgl2, 'no WebGL 2 here: no scene to collapse');
        await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
        await page.getByRole('button', { name: catalogText('chapters:reader.model.collapse') }).click();
        await expect(model(page)).toBeHidden();
        const term = text(page).getByRole('button', { name: SEED_AREA_LINK_TEXT });
        const top = () => term.evaluate((el) => el.getBoundingClientRect().top);
        // Where the reader reads, below the place of the scene.
        await term.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - window.innerHeight * 0.65));
        const before = await top();
        await term.click();
        await expect(model(page)).toBeInViewport();
        await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
      },
    );

    test(
      `#886: a term high in the window comes out from under the model (${width} px)`,
      { tag: ['@chapters', '@stack', '@cross-browser'] },
      async ({ page }) => {
        await open(page, 2);
        const webgl2 = await page.evaluate(() => document.createElement('canvas').getContext('webgl2') !== null);
        test.skip(!webgl2, 'no WebGL 2 here: no scene to collapse');
        await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
        await page.getByRole('button', { name: catalogText('chapters:reader.model.collapse') }).click();
        await expect(model(page)).toBeHidden();
        const term = text(page).getByRole('button', { name: SEED_AREA_LINK_TEXT });
        // Where the scene comes back to.
        await term.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - window.innerHeight * 0.22));
        await term.click();
        await expect(model(page)).toBeInViewport();
        const clear = async () => {
          const [scene, chosen] = [await model(page).boundingBox(), await term.boundingBox()];
          return chosen!.y >= scene!.y + scene!.height - 1 && chosen!.y + chosen!.height <= height;
        };
        await expect.poll(clear).toBe(true);
      },
    );
  });

// #858: a phone. The collapsed model comes back from anywhere, the line being read stays; "Předchozí / Další" are away
// while the reader scrolls back up.
for (const [width, height] of [
  [320, 568],
  [390, 844],
] as const)
  for (const scheme of ['light', 'dark'] as const)
    test.describe(`a phone (${width} × ${height}, ${scheme})`, () => {
      test.use({ viewport: { width, height }, colorScheme: scheme });
      const button = (page: Page, key: string) => page.getByRole('button', { name: catalogText(`chapters:${key}`) });

      /** The paragraph at 65 % of the window and how far off that line it is now. */
      const markLine = (page: Page) =>
        page.evaluate(() => {
          const y = window.innerHeight * 0.65;
          const line = [...document.querySelectorAll('#chapter-text p')].find(
            (p) => p.getClientRects().length > 0 && p.getBoundingClientRect().bottom > y,
          )!;
          const at = line.getBoundingClientRect();
          Object.assign(window, { line, share: Math.max(0, (y - at.top) / at.height) });
        });
      const lineOff = (page: Page) =>
        page.evaluate(() => {
          const { line, share } = window as unknown as { line: Element; share: number };
          const at = line.getBoundingClientRect();
          return Math.abs(at.top + share * at.height - window.innerHeight * 0.65);
        });

      test(
        `#858: the model is collapsed in a chapter and brought back from its middle (${width} px, ${scheme})`,
        { tag: ['@chapters', '@stack', '@cross-browser'] },
        async ({ page }) => {
          // Under 600 px of height the scene of a phone does not stick (looseSceneRule): it is collapsed at the top.
          const sticks = height >= 600;
          await open(page, 2);
          const webgl2 = await page.evaluate(() => document.createElement('canvas').getContext('webgl2') !== null);
          test.skip(!webgl2, 'no WebGL 2 here: no scene to collapse');
          await page.getByRole('button', { name: catalogText('shell:cookies.ok') }).click();
          const canvas = await model(page).locator('canvas').first().elementHandle();
          const handle = button(page, 'reader.model.expand');
          const collapse = button(page, 'reader.model.collapse');
          /** A tap where the button is: `click()` of a stuck button would first scroll to where it was laid out. */
          const tap = async (target: Locator) => {
            const at = await box(target);
            await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
          };
          if (sticks) {
            await page.evaluate(() => window.scrollTo(0, 2000));
            // The header slides away from the stuck button first (#655).
            await expect
              .poll(async () => {
                const header = await box(page.getByRole('banner'));
                return header.y + header.height;
              })
              .toBeLessThanOrEqual(0);
            await markLine(page);
          }
          await tap(collapse);
          await expect(handle).toBeFocused();
          await expect(model(page)).toBeHidden();
          if (sticks) expect(await lineOff(page)).toBeLessThanOrEqual(2);
          const at = await box(handle);
          expect(at.x).toBe(0);
          expect(Math.min(at.width, at.height)).toBeGreaterThanOrEqual(44);
          // Nothing of the text lies under it.
          expect((await box(text(page).locator('section:not([hidden]) p').first())).x).toBeGreaterThanOrEqual(at.width);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBe(0);
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await expect(handle).toBeInViewport();
          await page.evaluate(() => window.scrollTo(0, 1500));
          await markLine(page);
          await handle.click();
          await expect(collapse).toBeFocused();
          if (sticks) expect(await lineOff(page)).toBeLessThanOrEqual(2);
          await expect(model(page)).toBeInViewport();
          const scene = await box(model(page));
          expect(scene.y).toBeGreaterThanOrEqual(0);
          expect(scene.y).toBeLessThan(height / 3);
          // Hidden, not made again.
          expect(await canvas!.evaluate((el) => el.isConnected)).toBe(true);
          // Where the page had to leave the line for the scene, "Sbalit model" goes back to it.
          if (!sticks) {
            // Not stuck here, so a click scrolls nowhere; it also waits for the scene to have slid in.
            await collapse.click();
            await expect(model(page)).toBeHidden();
            await expect.poll(() => lineOff(page)).toBeLessThanOrEqual(2);
          }
        },
      );

      test(
        `#858: the buttons hide scrolling up, show scrolling down and at the end (${width} px, ${scheme})`,
        { tag: ['@chapters', '@stack', '@cross-browser'] },
        async ({ page }) => {
          await open(page, 2);
          const to = async (y: number) => {
            await page.evaluate((top) => window.scrollTo(0, top), y);
            // The page hears of a scroll with the next frame.
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          };
          await expect(nav(page)).toHaveCSS('opacity', '1');
          await to(1500);
          await expect(nav(page)).toHaveAttribute('data-floating', '');
          await expect(nav(page)).toHaveCSS('opacity', '1');
          const docTop = () => text(page).evaluate((el) => el.getBoundingClientRect().height);
          const tall = await docTop();
          await to(1200);
          await expect(nav(page)).toHaveCSS('opacity', '0');
          expect(await docTop()).toBe(tall);
          await to(1220);
          await to(1210);
          await expect(nav(page)).toHaveCSS('opacity', '0');
          await to(1400);
          await expect(nav(page)).toHaveCSS('opacity', '1');
          // Above the cookie bar (NAV-013).
          const cookies = page.getByRole('region', { name: catalogText('shell:cookies.label') });
          await expect
            .poll(async () => (await box(nav(page))).y + (await box(nav(page))).height)
            .toBeLessThanOrEqual((await box(cookies)).y);
          await to(1100);
          await expect(nav(page)).toHaveCSS('opacity', '0');
          // A keyboard reaches a hidden button, which brings them back.
          await nav(page).getByRole('link').first().focus();
          await expect(nav(page)).toHaveCSS('opacity', '1');
          await nav(page).getByRole('link').first().blur();
          await expect(nav(page)).toHaveCSS('opacity', '0');
          // The end of the text, also reached upwards from below it.
          await to(100_000);
          const end = await page.evaluate(() => window.scrollY);
          await to(end - 100);
          await expect(nav(page)).toHaveCSS('opacity', '1');
        },
      );
    });

test.describe('from 1024 px nothing changes (#858)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the bar stays while scrolling back up', { tag: ['@chapters', '@stack'] }, async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    await expect(nav(page)).toHaveAttribute('data-floating', '');
    await page.evaluate(() => window.scrollTo(0, 1000));
    await expect(nav(page)).toHaveAttribute('data-away', '');
    await expect(nav(page)).toHaveCSS('opacity', '1');
    await expect(page.getByRole('button', { name: catalogText('chapters:reader.model.expand') })).toHaveCount(0);
  });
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

// #392: Chromium at 200 % zoom of a 1366 × 900 window (683 × 450 CSS px): one column, the model above the text; the
// window is low, so the model scrolls away with the page.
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
      const published = await api.post(`/api/chapters/${id}/publish`, {
        data: { version, access: { audience: 'all-authenticated' } },
      });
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
    '#392: the model, the text, then "Další podkapitola"; a jump past the end of the subchapter counts it as read',
    { tag: ['@chapters', '@stack'] },
    async ({ page }) => {
      await page.goto(`/chapters/${short.id}?subchapter=${SHORT.ids[0]}`);
      await settle(page);
      await expect(page.getByRole('heading', { level: 2, name: SHORT.titles[0] })).toBeVisible();
      // The scene is there, one column: the model above the text.
      const scene = model(page).getByRole('application', { name: new RegExp(`^${catalogText('viewer:scene.label')}`) });
      await expect(scene).toBeVisible();
      expect((await box(model(page))).y).toBeLessThan((await box(text(page))).y);
      const next = nav(page).getByRole('link', { name: new RegExp(catalogText('chapters:reader.nav.next')) });
      // The reading order is the visual one: model, text, bar.
      expect(
        await page.evaluate(
          ([a, b, c]) =>
            Boolean(
              a!.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING &&
              b!.compareDocumentPosition(c!) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          [
            await model(page).elementHandle(),
            await text(page).elementHandle(),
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
      // CH-030: the page jumps past the end, which counts as reaching it.
      await page.keyboard.press('End');
      await expect(page.getByText(count(1))).toBeAttached();
      // On to "Další podkapitola", and on to the next subchapter.
      await tabTo(page, next);
      expect(await focusIn(model(page))).toBe(false);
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

// #864: on a computer the arrow of a model's detail hides the text, from any line of it, and gives it back there.
test.describe('the arrow that hides the text', () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const button = (page: Page, key: string) => page.getByRole('button', { name: catalogText(`chapters:${key}`) });

  test('hidden and shown by the keyboard at the same line', { tag: ['@chapters', '@stack'] }, async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo(0, 600));
    const hide = button(page, 'reader.chapterText.hide');
    await expect(hide).toBeInViewport();
    await hide.focus();
    const line = await page.evaluate(() => scrollY);
    await page.keyboard.press('Enter');
    const show = button(page, 'reader.chapterText.show');
    await expect(show).toBeFocused();
    await expect(show).toBeInViewport();
    await expect(text(page)).toBeHidden();
    expect((await box(model(page))).x).toBeLessThan(80);
    await page.keyboard.press('Enter');
    await expect(hide).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(line);
  });

  for (const [name, width, height] of [
    ['narrowed', 1024, 800],
    ['made lower (#886)', 1280, 500],
    ['narrowed and made lower (#886)', 900, 420],
  ] as const)
    test(
      `a window ${name} meanwhile: shown at the same paragraph`,
      { tag: ['@chapters', '@stack'] },
      async ({ page }) => {
        await open(page);
        await page.evaluate(() => window.scrollTo(0, 2000));
        // The paragraph at the line the reader reads by (65 % of the window).
        await page.evaluate(() => {
          const read = [...document.querySelectorAll('#chapter-text p')].find(
            (p) => p.getClientRects().length > 0 && p.getBoundingClientRect().bottom > innerHeight * 0.65,
          );
          Object.assign(window, { read });
        });
        await button(page, 'reader.chapterText.hide').click();
        await page.setViewportSize({ width, height });
        // Narrower than 1024 px the button of the scene's bar stands for the arrow.
        await button(page, width < 1024 ? 'reader.model.back' : 'reader.chapterText.show').click();
        await expect
          .poll(() =>
            page.evaluate(() => {
              const { top, bottom } = (window as unknown as { read: Element }).read.getBoundingClientRect();
              return top <= innerHeight * 0.65 + 2 && bottom >= innerHeight * 0.65 - 2;
            }),
          )
          .toBe(true);
      },
    );
});

// #875: a short phone, where the scene does not stick.
test(
  'on a phone of 320×568 the model keeps more than the rows under it leave of a sticky scene',
  { tag: ['@chapters', '@stack'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`/chapters/${chapter.id}`);
    await settle(page);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, 'no WebGL 2 here');
    const canvas = page.locator('[data-viewer-fill] canvas');
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThanOrEqual(160);
  },
);
