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
  await expect(page.getByRole('link', { name: shell.landing.start })).toHaveAttribute('href', '/sign-in');
  await expect(page.getByRole('link', { name: shell.landing.models })).toHaveAttribute(
    'href',
    '/sign-in?return=%2Fmodels',
  );
  // The stage of the model (#295): aria-hidden as a whole, a poster picture (a file of the release, alt text empty) with
  // the three area names on it; the live model comes later (stage tests below).
  const stage = page.locator('main [data-stage]');
  await expect(stage).toHaveCount(1);
  await expect(stage).toHaveAttribute('aria-hidden', 'true');
  await expect(stage.locator('img')).toHaveAttribute('alt', '');
  for (const name of Object.values(shell.landing.stage)) await expect(stage.getByText(name).first()).toBeAttached();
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
  await expect(coop(page).getByRole('link', { name: shell.landing.info })).toHaveAttribute('href', '/info');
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
      // #399: reduced motion, so axe never reads a callout chip or the poster of the stage mid-fade.
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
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
  await expect(page.getByRole('link', { name: shell.landing.start })).toHaveAttribute('href', '/sign-in');
  await expect(coop(page).getByRole('img', { name: shell.landing.facultyLfhkAlt })).toBeVisible();
  // The stage (#295) is its poster: the picture and the three area names on it, no canvas.
  await expect(page.locator('main [data-stage="poster"] img')).toBeVisible();
  await expect(page.locator('main [data-stage]').getByText(shell.landing.stage.outer)).toBeVisible();
  await expect(page.locator('main [data-stage] canvas')).toHaveCount(0);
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

// ---- The stage with a live model (#295) ----
// The stage first shows its poster; after load, idle and visibility the viewer is fetched and takes the poster's place
// in the same box. WebGL 2 comes from the browser the suite runs in (SwiftShader headless), so the live tests skip where
// it is missing; the fallbacks are tested with WebGL 2 switched off.
const stageBox = (page: Page) => page.locator('main [data-stage]');
const hasWebGL2 = (page: Page) =>
  page.evaluate(() => {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch {
      return false;
    }
  });
const withoutWebGL2 = (page: Page) =>
  page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type === 'webgl2' ? null : (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof original;
  });
const labelPositions = (page: Page) =>
  stageBox(page)
    .locator('[data-visible="true"]:not(svg *)')
    .evaluateAll((all) => all.map((el) => [(el as HTMLElement).style.left, (el as HTMLElement).style.top].join(' ')));

async function openLiveStage(page: Page) {
  await answerSummary(page, 'ok');
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
}

test('stage: the poster is swapped for the live model in the same box, nothing on the page moves, the canvas is out of the tab order', async ({
  page,
}) => {
  await answerSummary(page, 'ok');
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  // #399: measure React's poster, not the pre-rendered one, which createRoot may detach before boundingBox() (null).
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  await expect(stageBox(page).locator('img')).toBeVisible();
  const before = { stage: await stageBox(page).boundingBox(), coop: await coop(page).boundingBox() };
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
  const after = { stage: await stageBox(page).boundingBox(), coop: await coop(page).boundingBox() };
  expect(after.stage).toEqual(before.stage);
  expect(Math.abs(after.coop!.y - before.coop!.y)).toBeLessThanOrEqual(1);
  const canvas = stageBox(page).locator('canvas');
  await expect(canvas).toHaveCount(1);
  await expect(canvas).not.toHaveAttribute('tabindex', /.*/);
  await expect(canvas).toHaveCSS('touch-action', 'pan-y');
  // Tabbing through the page never lands on anything inside the stage.
  const focusedInStage: boolean[] = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    focusedInStage.push(await page.evaluate(() => !!document.activeElement?.closest('[data-stage]')));
  }
  expect(focusedInStage).not.toContain(true);
});

test('stage: the model turns by itself, a horizontal drag turns it, and the labels stay on their points', async ({
  page,
}) => {
  await openLiveStage(page);
  await expect.poll(() => labelPositions(page)).not.toEqual([]);
  const first = await labelPositions(page);
  await page.waitForTimeout(1500);
  expect(await labelPositions(page)).not.toEqual(first);
  const box = (await stageBox(page).boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width / 2;
  const beforeDrag = await labelPositions(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 160, y, { steps: 8 });
  await page.mouse.up();
  expect(await labelPositions(page)).not.toEqual(beforeDrag);
  // Labels are DOM inside the stage, over the model: every visible one is inside its box.
  const outside = await stageBox(page).evaluate((root) => {
    const edge = root.getBoundingClientRect();
    return [...root.querySelectorAll('[data-visible="true"]:not(svg *)')].some((el) => {
      const r = el.getBoundingClientRect();
      return r.left < edge.left - 1 || r.right > edge.right + 1;
    });
  });
  expect(outside).toBe(false);
});

test('stage: with reduced motion the model does not turn by itself, but a drag still turns it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLiveStage(page);
  await expect.poll(() => labelPositions(page)).not.toEqual([]);
  const first = await labelPositions(page);
  await page.waitForTimeout(1500);
  expect(await labelPositions(page)).toEqual(first);
  const box = (await stageBox(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await labelPositions(page)).not.toEqual(first);
});

test('stage: the wheel over the model scrolls the page (it is not captured for a zoom)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await openLiveStage(page);
  const box = (await stageBox(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

/** Every console error or warning of the page, with the file it names (the browser's own resource-failure lines). */
function recordConsole(page: Page) {
  const lines: { text: string; url: string }[] = [];
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type()))
      lines.push({ text: `${message.type()}: ${message.text()}`, url: message.location().url });
  });
  page.on('pageerror', (error) => lines.push({ text: `pageerror: ${error.message}`, url: '' }));
  return lines;
}

// What the page prints with the stage at its poster: the session and flag notices of the local release server. The
// fallback tests compare against the same page before the gate could act, so the stage adds nothing at all.
async function consoleOfPoster(page: Page, setup: (page: Page) => Promise<unknown>) {
  const lines = recordConsole(page);
  await setup(page);
  await answerSummary(page, 'ok');
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  return lines.map((line) => line.text);
}

for (const [name, setup] of [
  ['without WebGL 2', withoutWebGL2],
  [
    'with the connection set to save data',
    (page: Page) =>
      page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } })),
  ],
] as const) {
  test(`stage fallback ${name}: the poster stays, no model is downloaded, nothing in the console`, async ({ page }) => {
    const lines = recordConsole(page);
    const files: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/landing/stage/') && !request.url().endsWith('poster.webp'))
        files.push(request.url());
    });
    await setup(page);
    await answerSummary(page, 'ok');
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const atIdle = lines.map((line) => line.text);
    await page.waitForTimeout(6000); // past the idle timeout of the gate
    await expect(stageBox(page)).toHaveAttribute('data-stage', 'poster');
    await expect(stageBox(page).locator('img')).toBeVisible();
    await expect(stageBox(page).locator('canvas')).toHaveCount(0);
    expect(files).toEqual([]);
    // Nothing was added after the page settled, and nothing at all mentions the stage, the viewer or WebGL.
    expect(lines.map((line) => line.text)).toEqual(atIdle);
    expect(
      lines.filter(
        (line) => /stage|viewer|three|webgl|3d viewer/i.test(line.text) || /\/landing\/stage\//.test(line.url),
      ),
    ).toEqual([]);
  });
}

test('stage fallback: a model file that cannot be loaded leaves the poster, no message and nothing in the console', async ({
  page,
}) => {
  const lines = recordConsole(page);
  await answerSummary(page, 'ok');
  await page.route('**/landing/stage/anuloid.obj', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  await page.waitForTimeout(6000);
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'poster');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(stageBox(page).locator('[data-visible]:not(svg *)')).toHaveCount(0);
  // The browser itself prints one "Failed to load resource" line for the 404 it was served; the page adds nothing, and
  // everything else (session and flag notices of the server) is what the poster-only page prints too.
  const own = lines.filter((line) => line.url.endsWith('/landing/stage/anuloid.obj'));
  expect(own.map((line) => line.text)).toEqual([expect.stringMatching(/Failed to load resource/)]);
  const baseline = await consoleOfPoster(await page.context().newPage(), withoutWebGL2);
  expect(
    lines
      .filter((line) => !own.includes(line))
      .map((line) => line.text)
      .sort(),
  ).toEqual([...baseline].sort());
});

test('stage: while the model is still loading the canvas is locked (pan-y, no pointer events) and a vertical swipe over the stage scrolls the page; the same when live', async ({
  browser,
}) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 393, height: 500 } });
  const page = await context.newPage();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/landing/stage/anuloid.obj', async (route) => {
    await held;
    await route.continue();
  });
  await answerSummary(page, 'ok');
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  const canvas = stageBox(page).locator('canvas');
  await expect(canvas).toHaveCount(1, { timeout: 30_000 });
  await expect(canvas).toHaveCSS('touch-action', 'pan-y');
  await expect(canvas).toHaveCSS('pointer-events', 'none');
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'poster');
  await swipeUpOver(page, stageBox(page));
  const loadingScroll = await page.evaluate(() => window.scrollY);
  expect(loadingScroll, 'a vertical swipe over the stage while it loads').toBeGreaterThan(0);
  release();
  await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
  await expect(canvas).toHaveCSS('pointer-events', 'auto');
  await page.evaluate(() => window.scrollTo(0, 0));
  await swipeUpOver(page, stageBox(page));
  expect(await page.evaluate(() => window.scrollY), 'a vertical swipe over the live model').toBeGreaterThan(0);
  await context.close();
});

/** A real touch swipe upwards from the middle of `target` (Chromium DevTools touch events: the browser decides what scrolls). */
async function swipeUpOver(page: Page, target: ReturnType<typeof stageBox>) {
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ny?: number) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: ny === undefined ? [] : [{ x, y: ny }] });
  await touch('touchStart', y);
  for (let step = 1; step <= 10; step++) await touch('touchMove', y - step * 12);
  await touch('touchEnd');
  await page.waitForTimeout(300);
  await session.detach();
}

test('stage: dark navy in both colour modes (the same background in light and dark)', async ({ page }) => {
  await answerSummary(page, 'ok');
  const backgrounds: string[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    // #399: the page arrives with the landing markup pre-rendered in #root ([data-prerendered], inject.ts), and
    // createRoot (bootstrap.tsx) replaces it once i18n is ready – at a time not tied to page.goto's load event. The
    // stage read at once could be the pre-rendered node, detached before getComputedStyle ran, which then returns ""
    // (the flaky failure). Read the stage React rendered.
    await expect(page.locator('[data-prerendered]')).toHaveCount(0);
    backgrounds.push(await stageBox(page).evaluate((el) => getComputedStyle(el).backgroundColor));
  }
  expect(backgrounds[0]).toBe(backgrounds[1]);
  expect(backgrounds[0]).toBe('rgb(0, 54, 87)');
});

test('axe with the live stage: no serious or critical violation in light and dark at 1280, 393 and 320 px', async ({
  page,
}) => {
  await answerSummary(page, 'ok');
  const severe: string[] = [];
  for (const width of [1280, 393, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      // #399: the live stage turns by itself and its callouts fade in and out as they pass behind the model (and the
      // poster fades out); with reduced motion it stands still and nothing fades, so axe never reads a chip mid-fade.
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto('/');
      test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
      await expect(stageBox(page)).toHaveAttribute('data-stage', 'live', { timeout: 30_000 });
      await expect.poll(() => labelPositions(page)).not.toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${colorScheme} ${width}`,
      ).toBeLessThanOrEqual(width);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      for (const v of violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'))
        severe.push(`${colorScheme} ${width}px: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    }
  }
  expect(severe).toEqual([]);
});

test("stage fallback: a texture that cannot be downloaded adds nothing to the console (only the browser's own line for the 404)", async ({
  page,
}) => {
  const lines = recordConsole(page);
  await answerSummary(page, 'ok');
  await page.route('**/landing/stage/anuloid.png', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  test.skip(!(await hasWebGL2(page)), 'this browser has no WebGL 2');
  await page.waitForTimeout(6000);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const own = lines.filter((line) => line.url.endsWith('/landing/stage/anuloid.png'));
  expect(own.map((line) => line.text)).toEqual([expect.stringMatching(/Failed to load resource/)]);
  const baseline = await consoleOfPoster(await page.context().newPage(), withoutWebGL2);
  expect(
    lines
      .filter((line) => !own.includes(line))
      .map((line) => line.text)
      .sort(),
  ).toEqual([...baseline].sort());
});
