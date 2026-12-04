// The public home page (#254, NAV-008): hero with the two calls to action, the decorative composition, the three study
// steps, the cooperation block with the logo and the counts of published content, the favicon set. The counts come from
// GET /api/summary; the specs answer it themselves (page.route), so they run on the local release server and on the
// stack alike and can check the loading, the numbers and the failure. Layout (393 and 320 px), colour modes, axe,
// heading structure and layout shift (CLS while the counts arrive) are measured here; LCP/CLS of `/` on the reference
// network are in perf.spec.ts (the route list has `/`).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { texts } from '../lib/release';

const shell = texts.shell;
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const counts = { models: 12, chapters: 1234, quizzes: 3 };

async function answerSummary(page: Page, answer: 'ok' | 'error' | 'html') {
  await page.route('**/api/summary', async (route) => {
    if (answer === 'error') return route.fulfill({ status: 500, contentType: 'application/problem+json', body: '{}' });
    if (answer === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(counts) });
  });
}

const coop = (page: Page) => page.getByRole('region', { name: shell.landing.coopTitle });

test('hero: eyebrow above the h1, lead, two calls to action for a visitor, the composition hidden from assistive technology', async ({
  page,
}) => {
  await answerSummary(page, 'ok');
  await page.goto('/');
  await expect(h1(page)).toHaveText(shell.home.title);
  await expect(h1(page)).toHaveCount(1);
  const eyebrow = page.getByText(shell.landing.overline, { exact: true });
  await expect(eyebrow).toHaveCSS('text-transform', 'uppercase');
  expect(await eyebrow.textContent()).toBe('Medical Interactive Study Hub');
  // The design puts the eyebrow above the heading although the heading comes first in the document.
  const [eyebrowBox, h1Box] = [await eyebrow.boundingBox(), await h1(page).boundingBox()];
  expect(eyebrowBox!.y).toBeLessThan(h1Box!.y);
  await expect(page.getByText(shell.landing.lead)).toBeVisible();
  await expect(page.getByRole('link', { name: shell.landing.start })).toHaveAttribute('href', '/prihlaseni');
  await expect(page.getByRole('link', { name: shell.landing.models })).toHaveAttribute(
    'href',
    '/prihlaseni?navrat=%2Fmodels',
  );
  // The model preview: aria-hidden, a drawing from the design tokens (inline SVG), no picture file.
  const art = page.locator('main [aria-hidden="true"]:has(> svg)');
  await expect(art).toHaveCount(1);
  await expect(art.locator('img')).toHaveCount(0);
});

test('heading structure: one h1, h2 for the two sections, h3 for the three steps', async ({ page }) => {
  await answerSummary(page, 'ok');
  await page.goto('/');
  await expect(h1(page)).toHaveCount(1);
  const outline = await page.locator('main').getByRole('heading').allTextContents();
  expect(outline).toEqual([
    shell.home.title,
    shell.landing.howTitle,
    shell.landing.step1Title,
    shell.landing.step2Title,
    shell.landing.step3Title,
    shell.landing.coopTitle,
  ]);
  const levels = await page
    .locator('main')
    .getByRole('heading')
    .evaluateAll((all) => all.map((h) => h.tagName));
  expect(levels).toEqual(['H1', 'H2', 'H3', 'H3', 'H3', 'H2']);
  await expect(page.getByRole('region', { name: shell.landing.howTitle }).getByRole('listitem')).toHaveCount(3);
});

const faculties = [
  { id: 'fim-uhk', name: shell.landing.facultyFimAlt },
  { id: 'lfhk', name: shell.landing.facultyLfhkAlt },
];

test('cooperation block: both faculty logos with the full name as alternative, the counts show the published content', async ({
  page,
}) => {
  await answerSummary(page, 'ok');
  await page.goto('/');
  // No MISH logo here any more.
  await expect(coop(page).locator('img[src*="mish-logo"]')).toHaveCount(0);
  for (const { name } of faculties) {
    const logo = coop(page).getByRole('img', { name });
    await expect(logo, name).toHaveCount(1);
    await logo.scrollIntoViewIfNeeded();
    await expect(logo).toBeVisible();
    // Lazy logos below the centred hero: wait until the file is decoded.
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(logo.locator('xpath=ancestor::a')).toHaveAttribute('target', '_blank');
  }
  const terms = await coop(page).getByRole('term').allTextContents();
  expect(terms).toEqual([shell.landing.countModels, shell.landing.countChapters, shell.landing.countQuizzes]);
  const values = (await coop(page).getByRole('definition').allTextContents()).map((v) => v.replace(/\s/g, ' '));
  expect(values).toEqual(['12', '1 234', '3']);
  await expect(coop(page).getByRole('link', { name: shell.landing.info })).toHaveAttribute('href', '/informace');
});

for (const answer of ['error', 'html'] as const) {
  test(`the counts disappear when the summary fails (${answer}); the rest of the page stays`, async ({ page }) => {
    await answerSummary(page, answer);
    await page.goto('/');
    await expect(coop(page).getByText(shell.landing.coopText)).toBeVisible();
    await expect(coop(page).getByRole('definition')).toHaveCount(0);
    await expect(coop(page).getByRole('term')).toHaveCount(0);
    await expect(page.getByRole('link', { name: shell.landing.start })).toBeVisible();
  });
}

test('the counts block keeps its space while the summary loads: nothing below it moves when the numbers arrive', async ({
  page,
}) => {
  // Geometry instead of CLS: the CLS sum also counts a web-font swap, which depends on the machine's fallback fonts. The
  // summary is held until the page (fonts included) has settled, then the block and the footer must not move.
  await page.setViewportSize({ width: 393, height: 4000 });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/summary', async (route) => {
    await held;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(counts) });
  });
  await page.goto('/');
  await expect(coop(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const measure = async () => ({
    block: await coop(page).boundingBox(),
    footer: await page.getByRole('contentinfo').boundingBox(),
  });
  const before = await measure();
  release();
  await expect(coop(page).getByRole('definition')).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const after = await measure();
  expect(Math.abs(after.block!.height - before.block!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.footer!.y - before.footer!.y)).toBeLessThanOrEqual(1);
});

test('header: the MISH icon before the name is decorative, loads, has its size reserved; the link is still "MISH"', async ({
  page,
}) => {
  await answerSummary(page, 'ok');
  await page.goto('/');
  const brand = page.getByRole('banner').getByRole('link', { name: shell.app.name, exact: true });
  await expect(brand).toHaveAttribute('href', '/');
  const logo = brand.locator('img');
  await expect(logo).toHaveAttribute('alt', '');
  await expect(logo).toHaveAttribute('width', '32');
  await expect(logo).toHaveAttribute('height', '32');
  expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const box = await logo.boundingBox();
  expect([Math.round(box!.width), Math.round(box!.height)]).toEqual([32, 32]);
});

test('favicon set: ico, png 32, apple-touch, manifest with 192 and 512 icons are linked and served as images', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const heads = await page.evaluate(() =>
    [...document.head.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')].map(
      (link) =>
        [link.getAttribute('rel'), link.getAttribute('sizes'), link.getAttribute('href')].filter(Boolean).join(' '),
    ),
  );
  // /favicon.ico is the link Rsbuild adds for public/favicon.ico (16, 32 and 48 px inside the file).
  expect(heads.sort()).toEqual([
    'apple-touch-icon /apple-touch-icon.png',
    'icon /favicon.ico',
    'icon 32x32 /icons/favicon-32.png',
    'manifest /site.webmanifest',
  ]);
  for (const path of ['/favicon.ico', '/icons/favicon-32.png', '/apple-touch-icon.png']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toMatch(/^image\//);
    expect((await response.body()).length, path).toBeGreaterThan(500);
  }
  const manifest = (await (await request.get('/site.webmanifest')).json()) as {
    icons: { src: string; sizes: string; type: string }[];
  };
  expect(manifest.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()['content-type'], icon.src).toBe(icon.type);
    // PNG header: width and height in the IHDR chunk are the size the manifest announces.
    const png = await response.body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
  }
});

for (const width of [393, 320]) {
  test(`layout at ${width} px: no horizontal scrolling, everything reachable, tap targets of 44 px, light and dark`, async ({
    page,
  }) => {
    await answerSummary(page, 'ok');
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto('/');
      await expect(coop(page).getByRole('definition')).toHaveCount(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), colorScheme).toBeLessThanOrEqual(width);
      for (const name of [shell.landing.start, shell.landing.models]) {
        const box = await page.getByRole('link', { name }).boundingBox();
        expect(box!.height, name).toBeGreaterThanOrEqual(44);
        expect(box!.x + box!.width, name).toBeLessThanOrEqual(width);
      }
      // The counts stay inside the block (no overflow of a wide number at 320 px).
      const fits = await coop(page).evaluate((section) => {
        const edge = section.getBoundingClientRect().right;
        return [...section.querySelectorAll('dd, dt')].every((el) => el.getBoundingClientRect().right <= edge);
      });
      expect(fits, `${colorScheme} counts inside the block`).toBe(true);
    }
  });
}

test('axe: no serious or critical violation in light and dark at 1280, 393 and 320 px', async ({ page }) => {
  await answerSummary(page, 'ok');
  const severe: string[] = [];
  for (const width of [1280, 393, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto('/');
      await expect(coop(page).getByRole('definition')).toHaveCount(3);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      for (const v of violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'))
        severe.push(`${colorScheme} ${width}px: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    }
  }
  expect(severe).toEqual([]);
});

test('the pre-rendered page (no JavaScript) has the hero, the steps, the faculty logos and no empty space for counts', async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 393, height: 800 } });
  const page = await context.newPage();
  await page.goto('/');
  await expect(h1(page)).toHaveText(shell.home.title);
  await expect(page.getByRole('link', { name: shell.landing.start })).toHaveAttribute('href', '/prihlaseni');
  await expect(coop(page).getByRole('img', { name: shell.landing.facultyLfhkAlt })).toBeVisible();
  // Without scripting there are no counts: the reserved space is not rendered.
  const reserved = await coop(page).evaluate((section) => {
    const block = section.querySelector('[class*="counts"]');
    return block ? getComputedStyle(block).display : 'absent';
  });
  expect(['none', 'absent']).toContain(reserved);
  await context.close();
});

test('faculty logos follow the theme: the light variant in light, the white one in dark, by system and by data-theme (#281)', async ({
  page,
}) => {
  await answerSummary(page, 'ok');
  const shown = () =>
    coop(page)
      .locator('img')
      .evaluateAll((all) =>
        all
          .filter((img) => getComputedStyle(img.closest('picture')!).display !== 'none')
          .map((img) =>
            img
              .getAttribute('src')!
              .replace(/^.*\/img\//, '')
              .replace(/\.\w+$/, ''),
          ),
      );
  const expectVariant = async (variant: 'light' | 'dark') =>
    expect(await shown()).toEqual(faculties.map(({ id }) => `${id}-${variant}-480`));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expectVariant('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectVariant('dark');
  // data-theme wins over the system setting, in both directions.
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await expectVariant('light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expectVariant('dark');
});
