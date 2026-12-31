// #613: the model's detail on the compose stack – from 64rem the description beside the scene, a column that can be
// collapsed; narrower the scene on top of it. The seeded model (lib/seed.ts), opened as alice, who manages it.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { switchColorScheme } from '../lib/color-scheme';
import { AREAS } from '../lib/models';
import { chooseArea, modelRendered, sceneCanvas, showTexture } from '../lib/scene';
import { readSeed, SEED_MODEL_NAME } from '../lib/seed';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

const h1 = (page: Page) => page.getByRole('heading', { level: 1, name: SEED_MODEL_NAME });
const scene = (page: Page) => page.getByRole('region', { name: catalogText('models:detail.scene') });
const hide = (page: Page) => page.getByRole('button', { name: catalogText('models:detail.info.hide') });
const show = (page: Page) => page.getByRole('button', { name: catalogText('models:detail.info.show') });
const box = async (locator: Locator) => (await locator.boundingBox())!;
const noSidewaysScroll = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(0);

async function open(page: Page, width: number, height: number) {
  const { model } = readSeed();
  if (!model) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  await page.setViewportSize({ width, height });
  await page.goto(`/models/${model}`);
  await expect(h1(page)).toBeVisible();
  // Without WebGL 2 (headless Firefox on the runner) there is one column and no scene to lay out.
  const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
  test.skip(!webgl2, 'no WebGL 2 here');
  await modelRendered(page);
}

test(
  'on a tablet the header stays and covers nothing of the scene',
  { tag: ['@models', '@stack'] },
  async ({ page }) => {
    await open(page, 800, 1000);
    await page.evaluate(() => window.scrollTo(0, 300));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const header = await box(page.getByRole('banner'));
    expect(header.y).toBe(0);
    await expect.poll(async () => (await box(scene(page))).y).toBeGreaterThanOrEqual(header.height - 1);
  },
);

for (const width of [1280, 1024]) {
  test(
    `the description is beside the scene and its column collapses (${width} px)`,
    { tag: ['@models', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await open(page, width, 800);
      const title = await box(h1(page));
      const before = await box(scene(page));
      expect(before.x).toBeGreaterThanOrEqual(title.x + title.width);

      await hide(page).focus();
      await page.keyboard.press('Enter');
      await expect(show(page)).toBeFocused();
      await expect.poll(async () => (await box(scene(page))).x).toBeLessThan(80);
      await expect(page.getByRole('link', { name: catalogText('models:detail.edit') })).toHaveCount(0);
      await expect(h1(page)).toHaveCount(1);

      await page.keyboard.press('Enter');
      await expect(hide(page)).toBeFocused();
      await expect.poll(async () => (await box(scene(page))).x).toBe(before.x);
      await noSidewaysScroll(page);
    },
  );
}

// #995: the edge between the panel and the scene gives the panel its width, which the browser keeps.
test(
  'the panel is widened by dragging its edge, keeps the width over a reload and gives it up on a double click',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await open(page, 1280, 800);
    const edge = page.getByRole('separator', { name: catalogText('common:sidePanel.width') });
    const usual = (await box(scene(page))).x;
    const from = await box(edge);
    await page.mouse.move(from.x + from.width / 2, 200);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 120, 200, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await box(scene(page))).x).toBeCloseTo(usual + 120, 0);
    await page.reload();
    await expect.poll(async () => (await box(scene(page))).x).toBeCloseTo(usual + 120, 0);
    await edge.dblclick({ position: { x: from.width / 2, y: 200 } });
    await expect.poll(async () => (await box(scene(page))).x).toBe(usual);
    await noSidewaysScroll(page);
  },
);

// Text of 200 %: a column in rem would leave the scene a sliver; it keeps half of the window, its buttons uncovered.
test(
  'with large text the scene keeps half of a 1024 px window',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await open(page, 1024, 768);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await expect.poll(async () => (await box(scene(page))).width).toBeGreaterThanOrEqual(500);
    await noSidewaysScroll(page);
    // "?" by the keyboard: in sight and on top.
    const help = page.getByRole('button', { name: catalogText('viewer:controls.help') });
    await help.focus();
    expect(
      await help.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    ).toBe(true);
  },
);

test(
  'a tablet turned keeps the keyboard when the collapse button goes',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await open(page, 1180, 820);
    await hide(page).focus();
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect(h1(page)).toBeFocused();
  },
);

// The viewer swaps its one button for a bar at its own width while the page switches to one column. Here both hear of it
// in one go, so both change in one commit, whatever the machine: the keyboard stays with the viewer, both ways.
test(
  'the focus on "Textura a oblasti" stays with the viewer when it and the page switch at once',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await page.addInitScript(() => {
      const add = MediaQueryList.prototype.addEventListener;
      const pages: (() => void)[] = [];
      const viewers: ((event: Event) => void)[] = [];
      MediaQueryList.prototype.addEventListener = function (
        this: MediaQueryList,
        type: string,
        listener: (event: Event) => void,
      ) {
        const media = this.media;
        if (media === '(width >= 64rem)') pages.push(() => listener(new Event('change')));
        else if (media === '(width < 40rem)') {
          viewers.push(listener);
          add.call(this, type, () => {
            pages.forEach((tell) => tell());
            viewers.forEach((tell) => tell(new Event('change')));
          });
        } else add.call(this, type, listener);
      } as typeof add;
    });
    await open(page, 1440, 900);
    const toggle = page.locator('[data-panel-toggle] button');
    await toggle.focus();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(toggle).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(toggle).toBeFocused();
  },
);

for (const [width, height] of [
  [1023, 768],
  [390, 844],
  [320, 640],
] as const) {
  test(
    `the scene comes first and nothing is to collapse (${width} px)`,
    { tag: ['@models', '@stack', '@cross-browser'] },
    async ({ page }) => {
      await open(page, width, height);
      const stage = await box(scene(page));
      expect((await box(h1(page))).y).toBeGreaterThanOrEqual(stage.y + stage.height);
      await expect(hide(page)).toHaveCount(0);
      // A phone's model is as tall as it is wide (#255).
      if (width < 640) expect((await box(sceneCanvas(page))).height).toBeGreaterThanOrEqual(width - 1);
      await noSidewaysScroll(page);
    },
  );
}

test(
  'on a tablet the scene stays in sight, and what gets the keyboard is not behind it',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await open(page, 900, 700);
    await page.evaluate(() => window.scrollTo(0, 300));
    await expect.poll(async () => (await box(scene(page))).y).toBeGreaterThanOrEqual(0);
    // Back from the end of the description's column to its start, each link and button under the scene.
    const actions = page.getByRole('link', { name: catalogText('models:detail.edit') });
    await page.evaluate(() => window.scrollTo(0, 600));
    await actions.focus();
    const stage = await box(scene(page));
    expect((await box(actions)).y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
  },
);

/** The panel "Textura a oblasti" open on the texture with areas. */
async function openAreasTexture(page: Page) {
  // Not `openAreaList`: the first texture has no areas, so it would take the open panel for a closed one.
  const toggle = page.locator('[data-panel-toggle="panel"] button');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await showTexture(page, /^Oblasti( \(\d+\))?$/, catalogText('viewer:textures.label'));
}

// With an area picked the row of the selection takes room in the stage; the panel keeps all of its own.
for (const [width, height] of [
  [1023, 768],
  [700, 900],
] as const) {
  test(
    `picking an area with the panel open moves nothing and hides none of the panel (${width}×${height})`,
    { tag: ['@models', '@stack'] },
    async ({ page }) => {
      await open(page, width, height);
      await openAreasTexture(page);
      // The scene grows to the panel's own height first; only then the least height applies.
      await expect(scene(page)).toHaveCSS('min-block-size', '528px');
      const before = (await box(scene(page))).height;
      await chooseArea(page, catalogText('viewer:areas.label'), AREAS[1]);
      await expect.poll(async () => (await box(scene(page))).height).toBe(before);
      await expect
        .poll(() => page.locator('[data-panel-content]').evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeLessThanOrEqual(0);
    },
  );
}

test(
  'in a window under 44rem high the open panel leaves room for the text under the scene (800×600)',
  { tag: ['@models', '@stack'] },
  async ({ page }) => {
    await open(page, 800, 600);
    await openAreasTexture(page);
    const room = async () => {
      const stage = await box(scene(page));
      return 600 - stage.y - stage.height;
    };
    await expect.poll(room).toBeGreaterThanOrEqual(100);
    await chooseArea(page, catalogText('viewer:areas.label'), AREAS[1]);
    await expect.poll(room).toBeGreaterThanOrEqual(100);
  },
);

for (const [width, height] of [
  [1280, 420],
  [800, 420],
] as const) {
  test(
    `in a low window the scene scrolls with the page (${width}×${height})`,
    { tag: ['@models', '@stack'] },
    async ({ page }) => {
      await open(page, width, height);
      const top = (await box(scene(page))).y;
      await page.evaluate(() => window.scrollTo(0, 200));
      await expect.poll(async () => Math.round((await box(scene(page))).y)).toBe(Math.round(top - 200));
    },
  );
}

for (const width of [1280, 390]) {
  test(`axe in light and dark (${width} px)`, { tag: ['@models', '@stack'] }, async ({ page }) => {
    await open(page, width, 800);
    for (const scheme of ['light', 'dark'] as const) {
      await switchColorScheme(page, scheme, { reducedMotion: 'reduce' });
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(violations.map((violation) => violation.id)).toEqual([]);
    }
  });
}

// #875: low windows and large text.
test(
  'in a window narrow and low the bar under the model is in the first view (400×300)',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await open(page, 400, 300);
    const help = page.getByRole('button', { name: catalogText('viewer:controls.help') });
    await expect.poll(async () => (await box(help)).y + (await box(help)).height).toBeLessThanOrEqual(300);
  },
);

test(
  'with text of 150 % a low window keeps the scene with the list of areas under two windows (844×390)',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await open(page, 844, 390);
    await page.evaluate(() => (document.documentElement.style.fontSize = '150%'));
    await openAreasTexture(page);
    await expect.poll(async () => (await box(scene(page))).height).toBeGreaterThan(500);
    expect((await box(scene(page))).height).toBeLessThanOrEqual(600);
  },
);

for (const [width, height] of [
  [844, 390],
  [667, 375],
  [1280, 420],
] as const) {
  test(
    `the box of the loading scene is as high as the scene that comes (${width}×${height})`,
    { tag: ['@models', '@stack', '@cross-browser'] },
    async ({ page }) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(/\/api\/models\/[^/]+$/, async (route) => {
        await held;
        await route.continue();
      });
      const { model } = readSeed();
      await page.setViewportSize({ width, height });
      await page.goto(`/models/${model}`);
      const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
      test.skip(!webgl2, 'no WebGL 2 here');
      await expect(page.locator('[data-scene-slot]')).toBeVisible();
      const loading = (await box(page.locator('[data-viewer-fill]'))).height;
      release();
      await modelRendered(page);
      await expect.poll(async () => (await box(page.locator('[data-viewer-fill]'))).height).toBe(loading);
    },
  );
}

test(
  'a long list of areas ends after a whole option (1280×800)',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page }) => {
    // The seeded model with more rows in its areas file, as the page reads it.
    await page.route(/\/api\/models\/[^/]+$/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { otherTextures: { csvContent?: string }[] };
      for (const texture of body.otherTextures)
        texture.csvContent &&= [
          texture.csvContent.trim(),
          ...Array.from({ length: 18 }, (_, i) => `#10${10 + i}55;Oblast ${i}`),
        ].join('\n');
      await route.fulfill({ response, json: body });
    });
    await open(page, 1280, 800);
    await openAreasTexture(page);
    const list = page.getByRole('listbox', { name: catalogText('viewer:areas.label') });
    await expect(list.getByRole('option')).toHaveCount(AREAS.length + 18);
    const option = (await box(list.getByRole('option').first())).height;
    expect((await box(list)).height).toBeCloseTo(5 * option, 0);
  },
);
