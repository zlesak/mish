// The route with a 3D scene (@mish/3d-viewer + three, #20) on the release: three and the viewer exist once on the page
// (MF-01 at network level, as the prototype checked), the page is accessible, and the list never loads the scene.
// Since M2-7 the models scene is a real model: the one the warm-up seeded (lib/seed.ts), opened as alice on the stack.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { apps, catalogText, recordJs, texts } from '../lib/release';
import {
  areaCombobox,
  areaFocusArrivals,
  areaHighlights,
  centreShareOf,
  chooseArea,
  expectTexturedModel,
  modelRendered,
  sceneCanvas,
  showTexture,
  selectionRow,
} from '../lib/scene';
import { AREAS } from '../lib/models';
import { samePicture } from '../lib/png';
import { expectScrollTopClear } from '../lib/scroll-top';
import { readSeed, SEED_MODEL_NAME } from '../lib/seed';
import { SEED_CHAPTER_NAME } from '../lib/seed-chapter';
import { useSession } from '../lib/session';

/** The other texture of the seeded model, the one its areas CSV belongs to (named in lib/api.ts createModelViaApi). */
// The texture's name, with the number of its areas in the field and the list (#668).
const AREAS_TEXTURE = /^Oblasti( \(\d+\))?$/;

/** The seeded model's detail path; the warm-up must have seeded it (it runs before every @stack project). */
function seededPath(): string {
  const id = readSeed().model;
  if (!id) throw new Error('no seeded model: run the warm-up project first (it seeds the stack, lib/seed.ts)');
  return `/models/${id}`;
}

/** The listing as alice, filtered to the seeded model, and the link to its detail. */
async function seededLink(page: Page, context: BrowserContext) {
  await useSession(context, 'alice');
  await page.goto(`/models?q=${encodeURIComponent(SEED_MODEL_NAME)}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
  return page.getByRole('link', { name: SEED_MODEL_NAME, exact: true });
}

/** Downloaded script files that contain code of `pkg` (chunk maps of the release); workers excluded. */
function filesWith(requested: readonly string[], pkg: string): string[] {
  return [...new Set(requested)].filter((file) => {
    const app = apps.find((a) => file.startsWith(a.base) && (a.role === 'remote' || !file.startsWith('/remotes/')));
    const info = app?.chunkMap[file.slice(app.base.length)];
    return !!info && !info.worker && info.packages.includes(pkg);
  });
}

test(
  'the list leads to the scene; three, its addons and the viewer are downloaded once',
  { tag: ['@models', '@platform', '@stack'] },
  async ({ page, context }) => {
    const requested = recordJs(page);
    const link = await seededLink(page, context);
    await expect(link).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(filesWith(requested, 'three'), 'three on the list').toEqual([]);

    await link.click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await modelRendered(page);
    await page.waitForLoadState('networkidle');
    // Back to the list and into the scene again: nothing of the scene is fetched a second time.
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
    await page.getByRole('link', { name: SEED_MODEL_NAME, exact: true }).click();
    await expect(page.getByRole('application')).toBeVisible();
    await page.waitForLoadState('networkidle');

    expect(filesWith(requested, 'three'), 'three core').toHaveLength(1);
    expect(filesWith(requested, 'three/examples'), 'three addons').toHaveLength(1);
    expect(filesWith(requested, '@mish/3d-viewer'), 'viewer').toHaveLength(1);
    // The addons sit inside the viewer chunk, not next to three or in a remote's own code.
    expect(filesWith(requested, 'three/examples')).toEqual(filesWith(requested, '@mish/3d-viewer'));
    expect(requested.length, 'no script downloaded twice').toBe(new Set(requested).size);
  },
);

test(
  'the scene route has one h1, its own title and no serious or critical axe violation',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    // First display of a real uploaded model < 5 s (#140, nfr.md): the viewer's mark after the first frame with it,
    // from navigation start (includes the session restore of a signed-in user).
    const rendered = await page.evaluate(
      () => performance.getEntriesByName('mish:model-rendered')[0]?.startTime ?? Number.POSITIVE_INFINITY,
    );
    console.log(`seeded model first displayed after ${Math.round(rendered)} ms`);
    expect(rendered).toBeLessThan(5_000);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page).toHaveTitle(`${texts.shell.app.name} – ${SEED_MODEL_NAME}`);
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  },
);

test(
  'an unknown model id is the page of content that cannot be opened',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    for (const id of ['neznamy', '665f1c2ab4a3e21f9c0d1e7a']) {
      await page.goto(`/models/${id}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.common.unavailable.title);
    }
  },
);

test(
  'MF-01 over both remotes: the scenes of models and chapters share one three and one viewer',
  { tag: ['@models', '@chapters', '@platform', '@stack'] },
  async ({ page, context }) => {
    const requested = recordJs(page);
    const nav = page.getByRole('navigation', { name: texts.shell.nav.label });
    await (await seededLink(page, context)).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await modelRendered(page);
    // To the other remote's scene within the same page (client-side navigation, the shell stays).
    await nav.getByRole('link', { name: texts.shell.nav.chapters }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.chapters.page.title);
    // The seeded chapter (seed:chapter, M2-8), found with the listing's search; its first subchapter shows the seeded
    // model again, through the chapters remote.
    await page.getByRole('searchbox', { name: texts.chapters.list.filters.search }).fill(SEED_CHAPTER_NAME);
    await page.getByRole('link', { name: SEED_CHAPTER_NAME, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_CHAPTER_NAME);
    await modelRendered(page, 2);
    await expectTexturedModel(page);
    await page.waitForLoadState('networkidle');

    const three = filesWith(requested, 'three');
    expect(three, 'three core: one file for both remotes').toHaveLength(1);
    expect(filesWith(requested, '@mish/3d-viewer'), 'viewer: one file for both remotes').toHaveLength(1);
    // Which app's shared chunk serves it is Module Federation's choice (the first provider loaded); a remote that
    // bundles its own copy shows up as a second file (the W14 mutant).
    console.log(`three served once from ${three.join(', ')}`);
    expect(requested.length, 'no script downloaded twice').toBe(new Set(requested).size);
  },
);

test(
  'the scene route in this browser: the textured model with WebGL 2, otherwise the no-WebGL notice',
  { tag: ['@models', '@cross-browser', '@stack'] },
  async ({ page, context, browserName }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.info().annotations.push({ type: 'webgl2', description: `${browserName}: ${webgl2}` });
    // Expected per engine (DEVCR-V5 m4): Chromium (SwiftShader on Linux) and WebKit draw the scene; headless Firefox
    // on a GPU-less Linux runner has no WebGL 2 (not even with webgl.force-enabled), so there the viewer's notice is
    // what a user gets and what is checked. An engine losing WebGL 2 fails here instead of passing on the notice.
    expect(webgl2, `WebGL 2 in ${browserName}`).toBe(browserName !== 'firefox');
    if (webgl2) await expectTexturedModel(page);
    else await expect(page.getByText(catalogText('viewer:fallback.title'))).toBeVisible();
    expect(errors).toEqual([]);
  },
);

// BUG 1 of the real-model validation: on the release, choosing an area set the button state and the status line, but
// the area-highlight worker threw on start (the Module Federation runtime bundled into it) and the viewer showed its
// error instead of the highlight. The viewer's mark appears only once the highlight is drawn on the texture.
test(
  'choosing an area draws its highlight on the release: the mask worker runs without the federation runtime',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const workers: string[] = [];
    page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    expect(await areaHighlights(page)).toBe(0);

    // #243: the areas belong to the other texture of the seeded model; the main texture offers none.
    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    await chooseArea(page, texts.viewer.areas.label, AREAS[0]);
    await expect
      .poll(() => areaHighlights(page), { message: 'the viewer drew no area highlight', timeout: 15_000 })
      .toBe(1);
    await expect(page.getByText(catalogText('viewer:error.title'))).toHaveCount(0);
    // The worker is the isolated script of the release (pluginIsolatedWorkers), not a federated chunk. Since #295 the
    // shell provides the shared @mish/3d-viewer singleton (landing stage), so the worker may come from the shell's build.
    expect(workers).toEqual([
      expect.stringMatching(/^(\/remotes\/\w+)?\/static\/js\/worker\/textureMask\.worker\.\w+\.js$/),
    ]);
    expect(errors).toEqual([]);
  },
);

// #286: area callouts on the model detail (never run against a stack in this change; see the PR notes). Off by
// default; the toggle (and L) draws a label with the area name per area of the shown texture, the layer is hidden from
// assistive technology and no serious or critical axe violation remains with it on.
test(
  'area callouts: off by default, toggle and L show a label per area, no axe violation',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    // #399: a callout fades in (StageCallout's opacity transition, the viewer's callout-in animation) and toBeVisible
    // does not wait for opacity, so axe read the chip at about a quarter opacity over the scene and reported a false
    // colour-contrast violation. With reduced motion both are off (their own media queries and global.css), so the
    // chip is fully opaque as soon as it is drawn – no timing to wait for (the pattern of models-impact.spec.ts).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    const toggle = page.getByRole('button', { name: catalogText('viewer:callouts.toggle') });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('area-callouts')).toHaveCount(0);
    // #452: the state shows, not only in aria-pressed – on, the button is filled (another background, the icon inverted).
    const look = () => toggle.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]);
    const off = await look();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(0, 0);
    await expect.poll(look).not.toEqual(off);
    const layer = page.getByTestId('area-callouts');
    await expect(layer).toHaveAttribute('aria-hidden', 'true');
    // The seeded model (koule.obj, three horizontal bands) in the default view. Every area has several candidate
    // places and the viewer picks one that faces the camera, so the equator band must be labelled whatever order the
    // converted GLB has its triangles in (the CI failure: the single anchor of a ring landed on the far side).
    await expect(layer.getByText(AREAS[1], { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(layer.locator('[data-area-key]').first()).not.toHaveAttribute('tabindex', /.+/);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
    // #451: the camera panel is painted above the labels and keeps its clicks. The layout keeps labels clear of the
    // panel, so the worst case is forced: the selected label (raised among the labels) is moved right over
    // "Přiblížit". The topmost element there is still the button, and Playwright's click (which fails when another
    // element would get it) goes through.
    await page.getByRole('button', { name: texts.viewer.controls.show }).click();
    const zoomIn = page.getByRole('button', { name: texts.viewer.controls.zoomIn });
    await expect(zoomIn).toBeVisible();
    const label = layer.locator('[data-area-key]').first();
    await label.locator(':scope > span').last().click();
    await expect(label).toHaveAttribute('data-selected', 'true');
    const target = (await zoomIn.boundingBox())!;
    const centre = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
    // Moved and probed in one task, so no new camera frame can put the label back in between.
    const probe = await label.evaluate((callout, at) => {
      const node = callout as HTMLElement;
      const chip = () => node.lastElementChild!.getBoundingClientRect();
      const [x, y] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(node.style.transform)!.slice(1).map(Number);
      const before = chip();
      node.style.transform = `translate(${x! + at.x - (before.left + before.width / 2)}px, ${y! + at.y - (before.top + before.height / 2)}px)`;
      const after = chip();
      const top = document.elementFromPoint(at.x, at.y);
      return {
        covered: after.left <= at.x && at.x <= after.right && after.top <= at.y && at.y <= after.bottom,
        inPanel: !!top?.closest('[data-camera-panel]'),
        onChip: !!top && node.contains(top),
      };
    }, centre);
    expect(probe).toEqual({ covered: true, inPanel: true, onChip: false });
    await zoomIn.click({ timeout: 5_000 });
    // The choice is remembered, and L switches it back off from the canvas.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.locator('canvas[role="application"]').focus();
    await page.keyboard.press('l');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  },
);

// #452: the control help is no paragraph under the scene but the panel of a "?" button in the camera panel's bar. It
// opens on a click with the catalog's texts, passes axe while open, and Escape closes it with the focus back on "?".
// The canvas keeps a short description (visually hidden), which names the help.
test(
  'the control help opens behind "?", passes axe while open and closes on Escape with the focus on "?"',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    // A low window, where the viewer has its own height: "?" starts below the fold, so the click scrolls the page first
    // (QA D1: that scroll closed it).
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    const canvas = sceneCanvas(page);
    const description = page.locator(`[id="${await canvas.getAttribute('aria-describedby')}"]`);
    await expect(description).toContainText(texts.viewer.scene.hint);
    // Visually hidden: clipped to nothing, so no paragraph of help takes room under the scene.
    expect(await description.evaluate((el) => getComputedStyle(el).clipPath)).toBe('inset(50%)');

    const help = page.getByRole('button', { name: texts.viewer.controls.help });
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await help.evaluate((el) => el.getBoundingClientRect().top > window.innerHeight)).toBe(true);
    await help.click();
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    const panel = page.locator('[data-toggletip-panel]');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(texts.viewer.help.turn);
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    // A wheel scroll leaves it open (WCAG 1.4.13: it stays until dismissed).
    await page.mouse.move(10, 10);
    await page.mouse.wheel(0, 40);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toBeVisible();
    await help.focus();

    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await expect(help).toBeFocused();
  },
);

// The help is longer than most windows: its panel stays inside the window and scrolls, whatever part of the viewer is
// in sight, and its last row is reached by the wheel and by the keyboard.
async function expectHelpWhole(page: Page) {
  const help = page.getByRole('button', { name: texts.viewer.controls.help });
  await help.click();
  const panel = page.locator('[data-toggletip-panel]');
  const last = panel.locator('dd').last();
  await expect
    .poll(() =>
      panel.evaluate((el) => {
        const { top, bottom } = el.parentElement!.getBoundingClientRect();
        return Math.round(Math.max(-top, bottom - window.innerHeight, 0));
      }),
    )
    .toBe(0);
  await panel.hover();
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  await panel.evaluate((el) => el.scrollTo(0, 0));
  await help.focus();
  await page.keyboard.press('Tab');
  await expect(panel).toBeFocused();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
}

for (const [width, height] of [
  [768, 600],
  [768, 800],
  [1024, 600],
  [1024, 800],
  [1280, 600],
  [1280, 800],
  [844, 390],
  [390, 844],
  [320, 568],
] as const) {
  test(
    `the control help stays inside a ${width} × ${height} window`,
    { tag: ['@models', '@stack'] },
    async ({ page, context }) => {
      await page.setViewportSize({ width, height });
      await useSession(context, 'alice');
      for (const path of [seededPath(), `/chapters/${readSeed().chapter}`]) {
        await page.goto(path);
        await expectTexturedModel(page);
        await expectHelpWhole(page);
        // A part of the viewer scrolled out of the window.
        await page.evaluate(() => window.scrollBy(0, 250));
        await expectHelpWhole(page);
      }
      await page.getByRole('button', { name: texts.viewer.controls.fullscreen, exact: true }).click();
      await expect(page.locator('[data-fullscreen-root][data-fullscreen]')).toHaveCount(1);
      // Native fullscreen shows nothing outside the viewer's root: the panel is rendered in it there.
      await page.getByRole('button', { name: texts.viewer.controls.help }).click();
      await expect(page.locator('[data-fullscreen-root] [data-toggletip-panel]')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expectHelpWhole(page);
    },
  );
}

// The reader's stuck scene is smaller once the text is read under it. "?" does not make it whole again: the button
// would move from under the pointer, which closes the panel, which brings the button back, without end.
test(
  'the "?" of the reader\'s smaller scene stays under the pointer and opens',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await page.setViewportSize({ width: 768, height: 600 });
    await useSession(context, 'alice');
    await page.goto(`/chapters/${readSeed().chapter}`);
    await expectTexturedModel(page);
    await page.evaluate(() => window.scrollBy(0, 250));
    await expect(page.locator('[data-compact]')).toHaveCount(1);
    const help = page.getByRole('button', { name: texts.viewer.controls.help });
    const before = (await help.boundingBox())!;
    await help.click();
    await expect(page.locator('[data-toggletip-panel]')).toBeVisible();
    expect(await help.boundingBox()).toEqual(before);
    await expect(help).toHaveAttribute('aria-expanded', 'true');
  },
);

// #452 QA D2: on the narrowest phones the folded camera bar (the toggle, fullscreen, "?") fits the stage, and focusing
// any of its buttons never scrolls the stage (`overflow: hidden`) sideways.
for (const width of [320, 360]) {
  test(
    `the folded camera bar fits the stage at ${width} px`,
    { tag: ['@models', '@stack'] },
    async ({ page, context }) => {
      await page.setViewportSize({ width, height: 640 });
      await useSession(context, 'alice');
      await page.goto(seededPath());
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
      const stage = page.locator('[data-tip-bounds]');
      const buttons = page.getByRole('group', { name: texts.viewer.controls.group }).getByRole('button');
      await expect(buttons).toHaveCount(3);
      const box = (await stage.boundingBox())!;
      for (const button of await buttons.all()) {
        const b = (await button.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(box.x - 0.5);
        expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        await button.focus();
        expect(await stage.evaluate((el) => el.scrollLeft)).toBe(0);
      }
    },
  );
}

// #242 and #243 on the seeded model (main texture "Povrch" without areas, "Oblasti" with three areas): the main
// texture offers no areas, the other texture offers exactly its own, and rotating the model by dragging keeps the
// selected area – only a real click (no drag) on the model may change it.
test(
  'areas of the shown texture only; dragging the model keeps the selected area',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    await expect(areaCombobox(page, texts.viewer.areas.label)).toHaveCount(0);

    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    const list = page.getByRole('listbox', { name: texts.viewer.areas.label });
    await expect(list.getByRole('option')).toHaveText([...AREAS]);
    await chooseArea(page, texts.viewer.areas.label, AREAS[1]);
    const selected = selectionRow(page);
    await expect(selected).toHaveText(catalogText('viewer:areas.selected').replace('{name}', AREAS[1]));

    // Rotate: press on the model, move well beyond the click threshold, release. The browser still fires `click`.
    const canvas = await sceneCanvas(page).boundingBox();
    if (!canvas) throw new Error('no scene canvas');
    const cx = canvas.x + canvas.width / 2;
    const cy = canvas.y + canvas.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 60, cy + 20, { steps: 8 });
    await page.mouse.up();
    await expect(selected).toContainText(AREAS[1]);

    // A click outside the model (the stage's bottom left corner; the panel and the view cube hold the top ones) keeps it
    // too.
    await page.mouse.click(canvas.x + 4, canvas.y + canvas.height - 4);
    await expect(selected).toContainText(AREAS[1]);
  },
);

// #268 "Natočení na oblast": choosing an area turns the camera to it. The seeded sphere's "Jižní pól" (blue in the areas
// texture, koule-oblasti.jpg) lies below the default view, which looks at the equator (green). After the camera has
// arrived (the viewer's mark, not a timer) the selection is cleared, which shows the areas texture again without moving
// the camera: then the middle of the view must be the area's own colour, and the viewer reports it unoccluded.
test(
  'choosing an area turns the camera to it: the area colour fills the middle of the view, unoccluded',
  { tag: ['@models', '@cross-browser', '@stack'] },
  async ({ page, context, browserName }) => {
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    // Headless Firefox on a GPU-less Linux runner has no WebGL 2: no scene, nothing to turn (the notice is checked
    // in "the scene route in this browser").
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, `${browserName} has no WebGL 2 here`);
    await expectTexturedModel(page);
    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    const BLUE = [0, 0, 255] as const;
    // The default view: the equator in the middle, not the south pole (the check below can tell the two apart).
    await expect.poll(() => centreShareOf(page, [0, 255, 0]), { timeout: 10_000 }).toBeGreaterThan(0.9);
    expect(await centreShareOf(page, BLUE)).toBeLessThan(0.05);

    await chooseArea(page, texts.viewer.areas.label, AREAS[2]);
    await expect
      .poll(async () => (await areaFocusArrivals(page)).length, {
        message: 'the camera did not arrive at the area',
        timeout: 15_000,
      })
      .toBe(1);
    expect((await areaFocusArrivals(page))[0]).toMatchObject({ occluded: false, occlusion: 0, occluders: 0 });

    await page.getByRole('button', { name: catalogText('viewer:areas.clear') }).click();
    await expect(selectionRow(page)).toHaveText('');
    await expect
      .poll(() => centreShareOf(page, BLUE), { message: 'the middle of the view is not the area', timeout: 10_000 })
      .toBeGreaterThan(0.9);
  },
);

// #668: the panel's one button becomes a bar of buttons below the model on a phone; the focus stays with the panel.
test(
  'the focus on "Textura a oblasti" stays on it in the phone layout',
  { tag: ['@models', '@cross-browser', '@stack'] },
  async ({ page, context, browserName }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    // Without WebGL 2 there is no scene and no panel over it, only the plain list.
    const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    test.skip(!webgl2, `${browserName} has no WebGL 2 here`);
    const toggle = page.locator('[data-panel-toggle] button');
    await toggle.focus();
    await expect(toggle).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(toggle).toBeFocused();
  },
);

// #255: on a phone (iPhone 16, 393 px; and 320 px) the model is a full-width square and the control panel starts
// folded below it – the model is never covered or squeezed by the pad; light and dark pass axe, no horizontal scroll.
// #287: the view cube starts folded to an orientation icon there.
for (const [width, colorScheme] of [
  [393, 'light'],
  [320, 'dark'],
] as const) {
  test(
    `phone ${width} px (${colorScheme}): full-width model, folded controls below it, folded view cube`,
    { tag: ['@models', '@stack'] },
    async ({ page, context }) => {
      await page.setViewportSize({ width, height: 852 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await useSession(context, 'alice');
      await page.goto(seededPath());
      await expectTexturedModel(page);
      let canvas = (await sceneCanvas(page).boundingBox())!;
      const toggle = page.getByRole('button', { name: texts.viewer.controls.show });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      // On a phone the group of the camera panel has no box of its own (its buttons stand in the one bar).
      const controls = (await toggle.boundingBox())!;
      expect(canvas.width).toBeGreaterThan(width - 80);
      expect(canvas.height).toBeGreaterThanOrEqual(canvas.width - 1);
      expect(controls.y).toBeGreaterThanOrEqual(canvas.y + canvas.height - 1); // below, not over the model
      // #287: the view cube starts folded to its orientation icon (a button's size, 44 px for touch) over the model's top right corner –
      // and a tap opens it. #668: the buttons of the panel are below the model.
      const cube = page.getByRole('group', { name: texts.viewer.controls.viewCube });
      const cubeToggle = cube.getByRole('button', { name: texts.viewer.controls.cubeShow });
      await expect(cubeToggle).toHaveAttribute('aria-expanded', 'false');
      const front = cube.locator('button[data-view="+z"]');
      await expect(front).toBeHidden();
      const icon = (await cube.boundingBox())!;
      const textureButton = (await page.locator('[data-panel-toggle="panel"] button').boundingBox())!;
      expect(textureButton.y).toBeGreaterThanOrEqual(canvas.y + canvas.height - 1);
      expect(Math.max(icon.width, icon.height)).toBeLessThanOrEqual(45);
      expect(icon.y).toBeGreaterThanOrEqual(canvas.y - 1);
      expect(icon.x + icon.width).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
      await cubeToggle.click();
      await expect(front).toBeVisible();
      await expect(cube.getByRole('button', { name: texts.viewer.controls.cubeHide })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      // Opened (the user's choice), the 96 px block covers an eighth of the model's area at most – at 320 px a third of its
      // width; axe below sees it open.
      const opened = (await cube.boundingBox())!;
      expect(Math.max(opened.width, opened.height)).toBeLessThanOrEqual(97);
      expect((opened.width * opened.height) / (canvas.width * canvas.height)).toBeLessThanOrEqual(1 / 8);
      // #268: folded, the controls are one bar – the toggle and fullscreen.
      await expect(page.getByRole('button', { name: texts.viewer.controls.fullscreen })).toBeVisible();
      await toggle.click();
      // #280: one pad – the four directions rotate, and pan once its middle switch is on.
      await expect(page.getByRole('button', { name: texts.viewer.controls.rotateUp })).toBeVisible();
      await page.getByRole('button', { name: texts.viewer.controls.panMode }).click();
      await expect(page.getByRole('button', { name: texts.viewer.controls.panUp })).toBeVisible();
      await expect(page.getByRole('button', { name: texts.viewer.controls.rotateUp })).toHaveCount(0);
      // #268: opened, the whole panel (pads) still covers at most a minor part of the model (both
      // measured now: opening may have scrolled the page).
      const open = (await page.getByTestId('camera-pad').boundingBox())!;
      canvas = (await sceneCanvas(page).boundingBox())!;
      const covered =
        Math.max(0, Math.min(canvas.x + canvas.width, open.x + open.width) - Math.max(canvas.x, open.x)) *
        Math.max(0, Math.min(canvas.y + canvas.height, open.y + open.height) - Math.max(canvas.y, open.y));
      expect(covered / (canvas.width * canvas.height)).toBeLessThan(0.25);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBe(0);
      // Audited from the top: scrolled to the pad, the sticky header lies half over the open view cube.
      await page.evaluate(() => window.scrollTo(0, 0));
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
    },
  );
}

/** A PNG of the scene canvas, to tell whether a keyboard command moved the camera. */
/**
 * The scene's own picture. The overlays over the canvas (panel, "Vzhled", view cube; `data-scene-overlay`) are not in
 * it: on the stack 2 px of the palette icon came out different in every element shot, which kept `settledShot` from
 * ever settling (VUI R4), and a turned cube must not stand in for a moved camera. Cleared with `opacity`, set on the
 * elements themselves, which the CSP allows (a `<style>` added to the page it refuses), and read back before the shot.
 */
const canvasShot = async (page: Page) => {
  const overlays = page.locator('[data-scene-overlay], [data-selection-row]');
  const set = (opacity: '0' | '') =>
    overlays.evaluateAll(
      (elements, value) =>
        elements.map((element) => {
          const { style } = element as HTMLElement;
          style.transition = value && 'none';
          style.opacity = value;
          return getComputedStyle(element).opacity;
        }),
      opacity,
    );
  try {
    expect([...new Set(await set('0'))], 'the overlays would be in the shot').toEqual(['0']);
    return (await sceneCanvas(page).screenshot()).toString('base64');
  } finally {
    await set('');
  }
};

/** Whether the scene shows something else than `shot` by more than the renderer's noise (#808). */
const movedFrom = async (page: Page, shot: string) =>
  !samePicture(Buffer.from(shot, 'base64'), Buffer.from(await canvasShot(page), 'base64'));

/**
 * #268 DEVCR m3: the area and preset flights take 1.5 s. A "before" shot taken mid-flight would let a no-op command
 * pass for a move, so wait until two shots in a row show the same (the camera stopped) and return the last.
 */
const settledShot = async (page: Page) => {
  let last = await canvasShot(page);
  let settled = last;
  await expect
    .poll(
      async () => {
        settled = last;
        last = await canvasShot(page);
        // #808: a still scene may differ in a pixel or so.
        return samePicture(Buffer.from(settled, 'base64'), Buffer.from(last, 'base64'));
      },
      { message: 'the scene did not stop moving', intervals: [250], timeout: 15_000 },
    )
    .toBe(true);
  return last;
};

// #268 keyboard only on the seeded model: from the search of the areas Tab walks the rest of the stage (appearance, the view
// cube's 26 views, reset and toggle, the panel – closed by default since #280, opened here from the keyboard) and leaves it, Shift+Tab comes back to the canvas (no trap either way), the canvas keys pan
// and pick preset views (VUI: Shift + B too), O and the panel's "Zaměřit oblast" fly to the selected area (the viewer's
// mark counts the arrivals), F enters and leaves fullscreen.
test(
  'keyboard only: canvas shortcuts, focusing the selected area and fullscreen, no focus trap',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    // The viewer must survive the walk: a tooltip at the stage edge once looped until React gave up (#185).
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED_MODEL_NAME);
    await expectTexturedModel(page);
    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    await chooseArea(page, texts.viewer.areas.label, AREAS[1]);
    await expect.poll(() => areaHighlights(page), { timeout: 15_000 }).toBe(1);
    // Choosing the area flew the camera there (one arrival; reduced motion: at once).
    await expect.poll(async () => (await areaFocusArrivals(page)).length, { timeout: 15_000 }).toBe(1);

    // #280: the camera panel starts closed on a wide screen too, with fullscreen reachable beside its toggle; Enter
    // on the toggle opens it. Focus then goes back to the area combobox, where the walk starts.
    const panelToggle = page.getByRole('button', { name: texts.viewer.controls.show });
    await expect(panelToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: texts.viewer.controls.fullscreen })).toBeVisible();
    // The camera panel's button; the row of the selection has one of the same name (#668).
    const panelButton = page
      .getByRole('group', { name: texts.viewer.controls.group })
      .getByRole('button', { name: texts.viewer.controls.focusArea });
    await expect(panelButton).toBeHidden();
    await panelToggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: texts.viewer.controls.hide })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    // #302: the view cube starts folded; opened here (a click), so the walk passes its views and tools too.
    await page.getByRole('button', { name: texts.viewer.controls.cubeShow }).click();
    await areaCombobox(page, texts.viewer.areas.label).focus();

    // Tab from the combobox walks the rest of the stage and leaves it; nothing is visited twice.
    // Each element is marked when visited (#287: two buttons share a name – "Výchozí pohled" at the cube and in the
    // panel – so names cannot tell a second visit).
    const here = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const view = el?.getAttribute('data-view');
        const name = view
          ? `VIEW:${view}`
          : el
            ? `${el.tagName}:${el.getAttribute('aria-label') ?? el.textContent ?? ''}`
            : '';
        const seen = !!el?.hasAttribute('data-e2e-visited');
        el?.setAttribute('data-e2e-visited', '');
        // The help scrolls, so it is a stop of its own right after "?" (#857); it is rendered beside the stage.
        return { name, seen, inStage: !!el?.closest('[data-tip-bounds], [data-toggletip-panel]') };
      });
    const visited: string[] = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const { name, seen, inStage } = await here();
      if (!inStage) break;
      expect(seen, `visited twice: ${name} (after ${visited.join(' | ')})`).toBe(false);
      visited.push(name);
    }
    expect((await here()).inStage, 'Tab never left the stage').toBe(false);
    expect(visited).toContain(`BUTTON:${texts.viewer.appearance.show}`);
    // #290: the 26 views of the cube are one tab stop (roving focus; the arrow keys move between them): the front
    // face, +Z, which holds it until another view is focused.
    expect(visited.filter((name) => name.startsWith('VIEW:'))).toEqual(['VIEW:+z']);
    // #302: no arrows around the cube, neither in the DOM nor in the tab order.
    await expect(page.locator('[data-arrow]')).toHaveCount(0);
    // #287: "Výchozí pohled" at the cube (and in the panel) and the cube's toggle.
    expect(visited.filter((name) => name === `BUTTON:${texts.viewer.controls.reset}`)).toHaveLength(2);
    expect(visited).toContain(`BUTTON:${texts.viewer.controls.cubeHide}`);
    expect(visited).toContain(`BUTTON:${texts.viewer.controls.panMode}`);
    expect(visited).toContain(`BUTTON:${texts.viewer.controls.focusArea}`);
    // Shift+Tab comes back through the stage to the canvas.
    for (let i = 0; i < 60 && !(await sceneCanvas(page).evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Shift+Tab');
    }
    await expect(sceneCanvas(page)).toBeFocused();

    // Pan and a preset view change the picture.
    let before = await settledShot(page);
    await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => movedFrom(page, before), { message: 'Shift+← did not pan' }).toBe(true);
    before = await settledShot(page);
    await page.keyboard.press('h');
    await expect.poll(() => movedFrom(page, before), { message: 'H did not show the +Y view' }).toBe(true);
    before = await settledShot(page);
    await page.keyboard.press('Shift+B');
    await expect.poll(() => movedFrom(page, before), { message: 'Shift+B did not show the −X view' }).toBe(true);

    // O flies back to the selected area (CAM's focusSelectedArea): one more arrival, the highlight is not redrawn.
    await page.keyboard.press('o');
    await expect.poll(async () => (await areaFocusArrivals(page)).length, { timeout: 15_000 }).toBe(2);
    // The same from the panel button, reached with Tab and pressed with Enter.
    const focusButton = panelButton;
    await expect(focusButton).toBeEnabled();
    for (let i = 0; i < 40 && !(await focusButton.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(focusButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await areaFocusArrivals(page)).length, { timeout: 15_000 }).toBe(3);
    expect(await areaHighlights(page)).toBe(1);

    // Back to the canvas (Shift+Tab), then F: fullscreen (the API, or the in-page fallback); F again leaves it.
    for (let i = 0; i < 40 && !(await sceneCanvas(page).evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Shift+Tab');
    }
    await expect(sceneCanvas(page)).toBeFocused();
    const stage = page.locator('[data-tip-bounds]');
    await page.keyboard.press('f');
    await expect(stage).toHaveAttribute('data-fullscreen', /^(native|fallback)$/);
    await expect(page.getByRole('button', { name: texts.viewer.controls.exitFullscreen })).toBeVisible();
    await page.keyboard.press('f');
    await expect(stage).not.toHaveAttribute('data-fullscreen');
    await expect(page.getByText(catalogText('viewer:error.title'))).toHaveCount(0);
    expect(errors).toEqual([]);
  },
);

// VUI: the view cube in the scene's top right corner turns with the camera; a press on a face shows the model from
// that axis, and then that face is the one in front (the middle of the cube belongs to it). #302: no arrows; the cube
// starts folded and, opened, is one compact block with "Výchozí pohled", only the face in front labelled; the 26 views
// are reached by mouse and by keyboard (roving focus).
test(
  'the view cube: a face shows the model from its axis and then faces the viewer',
  // In every engine (DEVCR m6): the faces are CSS 3D transforms (one matrix per part, no preserve-3d, #305), hit-tested by each browser.
  { tag: ['@models', '@cross-browser', '@stack'] },
  async ({ page, context, browserName }) => {
    // Headless Firefox on the GPU-less runner has no WebGL 2 (see the test above): no scene, so no cube to press.
    test.skip(browserName === 'firefox', 'no WebGL 2 in headless Firefox on the runner');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expectTexturedModel(page);
    const cube = page.getByRole('group', { name: texts.viewer.controls.viewCube });
    // An element shot of the canvas (taller than the window) scrolls the page; the cube sits at the stage's top edge,
    // so it is brought fully into view before every hit test and press (VUI R4).
    const showCube = () => cube.evaluate((root) => root.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    // #290: the face that looks at the camera (labelled), not what lies in the middle of the cube – in the oblique default
    // view that is the edge area between +Z and −X.
    const frontFace = () =>
      cube.evaluate((root) => {
        root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        return root.querySelector('[data-axis][data-facing]')?.getAttribute('data-view') ?? null;
      });
    const labelled = () =>
      cube.evaluate((root) =>
        [...root.querySelectorAll('[data-axis][data-facing]')].map((f) => f.getAttribute('data-view')),
      );
    // By the view's id: its name follows the model's orientation.
    const viewButton = (id: string) => cube.locator(`button[data-view="${id}"]`);
    // #302: folded by default, on a wide stage too; opened by its toggle, one compact block (96 px).
    await expect(cube).toHaveAttribute('data-open', 'false');
    await cube.getByRole('button', { name: texts.viewer.controls.cubeShow }).click();
    await expect(cube).toHaveAttribute('data-open', 'true');
    await expect(cube.locator('[data-arrow]')).toHaveCount(0);
    const block = (await cube.boundingBox())!;
    expect(Math.max(block.width, block.height)).toBeLessThanOrEqual(97);
    // The default view looks from the front left: +Z is in the middle of the cube, and the only face labelled.
    expect(await frontFace()).toBe('+z');
    expect(await labelled()).toEqual(['+z']);
    const before = await settledShot(page);
    const pointAtCube = async () => {
      await showCube();
      const box = (await cube.getByTestId('view-cube').boundingBox())!;
      // #300: the shots scroll the page to the canvas, so the cube is brought back first, and the pointer goes there only
      // once the hit test finds it: otherwise it would land on the canvas, and what follows with it. The shots leave the
      // hit test alone (opacity, `canvasShot`).
      await expect
        .poll(
          () =>
            cube.evaluate((root, { x, y }) => document.elementFromPoint(x, y)?.closest('[role="group"]') === root, {
              x: box.x + box.width / 2,
              y: box.y + box.height / 2,
            }),
          { message: 'the cube is not hit-testable yet' },
        )
        .toBe(true);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    };
    await pointAtCube();
    // The −X face is visible on the left in the default view: press it where it is drawn and nothing else lies – that
    // point must be the face itself, not the canvas, another face or an overlay (a face that looks pressable
    // but is not).
    const minusX = (await viewButton('-x').boundingBox())!;
    const press = await page.evaluate(
      ({ box, view }) => {
        for (let fx = 0.2; fx <= 0.8; fx += 0.1) {
          for (let fy = 0.2; fy <= 0.8; fy += 0.1) {
            const x = box.x + box.width * fx;
            const y = box.y + box.height * fy;
            if (document.elementFromPoint(x, y)?.closest('button[data-view]')?.getAttribute('data-view') === view)
              return { x, y };
          }
        }
        return null;
      },
      { box: minusX, view: '-x' },
    );
    expect(press, 'no point of the −X face is free to press').not.toBeNull();
    await page.mouse.click(press!.x, press!.y);
    await expect.poll(frontFace, { message: 'the cube did not turn with the camera' }).toBe('-x');
    await expect.poll(labelled, { message: 'the face in front is not the one labelled' }).toEqual(['-x']);
    await expect.poll(() => movedFrom(page, before), { message: 'the −X face did not move the camera' }).toBe(true);
    // #287: "Výchozí pohled" at the cube flies back to the default view (+Z in front again).
    await cube.getByRole('button', { name: texts.viewer.controls.reset }).click();
    await expect.poll(frontFace, { message: '"Výchozí pohled" at the cube did not reset the view' }).toBe('+z');
    // #290: all 26 views by keyboard: Tab reaches the cube once, the arrow keys move along X and Y, Enter presses; the
    // view the camera looks from is highlighted on the cube (aria-current).
    await viewButton('+z').focus();
    await page.keyboard.press('ArrowRight');
    await expect(viewButton('+x+z')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cube.locator('button[aria-current="true"]')).toHaveAttribute('data-view', '+x+z');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(cube.locator('button[aria-current="true"]')).toHaveAttribute('data-view', '+x+y+z');
    await cube.getByRole('button', { name: texts.viewer.controls.reset }).click();
    await expect.poll(frontFace).toBe('+z');
    // The cube folds to its orientation icon and opens again.
    await cube.getByRole('button', { name: texts.viewer.controls.cubeHide }).click();
    await expect(viewButton('+z')).toBeHidden();
    await cube.getByRole('button', { name: texts.viewer.controls.cubeShow }).click();
    await expect.poll(frontFace).toBe('+z');
    // A drag beside the cube (not on a face) still turns the model.
    const moved = await settledShot(page);
    await showCube();
    const box = (await cube.boundingBox())!;
    await page.mouse.move(box.x - 40, box.y + box.height + 40);
    await page.mouse.down();
    await page.mouse.move(box.x - 140, box.y + box.height + 60, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() => movedFrom(page, moved), { message: 'a drag next to the cube did not turn the model' })
      .toBe(true);
  },
);

// #290: on touch (pointer: coarse) the cube's edge and corner areas – the buttons and their pointer-only copies – take no
// touch; the faces do (a tap on a face flies the camera there).
test.describe('view cube on touch', () => {
  test.use({ hasTouch: true, isMobile: true });
  test(
    'only the faces take touch: edge and corner areas have pointer-events none',
    { tag: ['@models', '@stack'] },
    async ({ page, context }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await useSession(context, 'alice');
      await page.goto(seededPath());
      await expectTexturedModel(page);
      const cube = page.getByRole('group', { name: texts.viewer.controls.viewCube });
      if ((await cube.getAttribute('data-open')) === 'false') {
        await cube.getByRole('button', { name: texts.viewer.controls.cubeShow }).click();
      }
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      const events = await cube.evaluate((root) => {
        const of = (selector: string) =>
          [...root.querySelectorAll<HTMLElement>(selector)].map((el) => getComputedStyle(el).pointerEvents);
        return { cells: of('[data-view]:not([data-axis])'), faces: of('[data-axis]') };
      });
      expect(events.cells).toHaveLength(26 - 6 + 28);
      expect(new Set(events.cells)).toEqual(new Set(['none']));
      expect(new Set(events.faces)).toEqual(new Set(['auto']));
    },
  );
});

// #288: on the model detail "Nahoru" (footer link on narrow screens, gutter button on wide ones) never covers the viewer.
for (const width of [320, 393, 1280])
  test(
    `"Nahoru" does not overlap the 3D scene on the model detail (${width} px)`,
    { tag: ['@models', '@stack'] },
    async ({ page, context }) => {
      await page.setViewportSize({ width, height: 800 });
      await useSession(context, 'alice');
      await page.goto(seededPath());
      await modelRendered(page);
      await expectScrollTopClear(page, [sceneCanvas(page)]);
    },
  );
