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
} from '../lib/scene';
import { AREAS } from '../lib/models';
import { readSeed, SEED_MODEL_NAME } from '../lib/seed';
import { SEED_CHAPTER_NAME } from '../lib/seed-chapter';
import { useSession } from '../lib/session';

/** The other texture of the seeded model, the one its areas CSV belongs to (named in lib/api.ts createModelViaApi). */
const AREAS_TEXTURE = /^Oblasti$/;

/** The seeded model's detail path; the warm-up must have seeded it (it runs before every @stack project). */
function seededPath(): string {
  const id = readSeed().model;
  if (!id) throw new Error('no seeded model: run the warm-up project first (it seeds the stack, lib/seed.ts)');
  return `/models/${id}`;
}

/** The listing as alice, filtered to the seeded model, and the link to its detail. */
async function seededLink(page: Page, context: BrowserContext) {
  await useSession(context, 'alice');
  await page.goto(`/models?hledat=${encodeURIComponent(SEED_MODEL_NAME)}`);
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
    await expect(page).toHaveTitle(`${SEED_MODEL_NAME} – ${texts.shell.app.name}`);
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  },
);

test('an unknown model id is the shell 404 page', { tag: ['@models', '@stack'] }, async ({ page, context }) => {
  await useSession(context, 'alice');
  for (const id of ['neznamy', '665f1c2ab4a3e21f9c0d1e7a']) {
    await page.goto(`/models/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.notFound.title);
  }
});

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
    // The worker is the isolated script of the release (pluginIsolatedWorkers), not a federated chunk.
    expect(workers).toEqual([
      expect.stringMatching(/^\/remotes\/\w+\/static\/js\/worker\/textureMask\.worker\.\w+\.js$/),
    ]);
    expect(errors).toEqual([]);
  },
);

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
    const box = areaCombobox(page, texts.viewer.areas.label);
    await expect(box).toHaveCount(0);

    await showTexture(page, AREAS_TEXTURE, texts.viewer.textures.label);
    await box.click();
    await expect(page.getByRole('option')).toHaveText([...AREAS]);
    await box.press('Escape');
    await chooseArea(page, texts.viewer.areas.label, AREAS[1]);
    const selected = page.getByRole('status').filter({ hasText: AREAS[1] });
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
    await expect(box).toHaveValue(AREAS[1]);
    await expect(selected).toBeVisible();

    // A click outside the model (the stage's bottom left corner; the top corners hold the comboboxes and the view cube,
    // VUI) keeps it too.
    await page.mouse.click(canvas.x + 4, canvas.y + canvas.height - 4);
    await expect(box).toHaveValue(AREAS[1]);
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
    await expect(areaCombobox(page, texts.viewer.areas.label)).toHaveValue('');
    await expect
      .poll(() => centreShareOf(page, BLUE), { message: 'the middle of the view is not the area', timeout: 10_000 })
      .toBeGreaterThan(0.9);
  },
);

// #255: on a phone (iPhone 16, 393 px; and 320 px) the model is a full-width square and the control panel starts
// folded below it – the model is never covered or squeezed by the pad; light and dark pass axe, no horizontal scroll.
for (const [width, colorScheme] of [
  [393, 'light'],
  [320, 'dark'],
] as const) {
  test(
    `phone ${width} px (${colorScheme}): full-width model, folded controls below it`,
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
      const controls = (await page.getByRole('group', { name: texts.viewer.controls.group }).boundingBox())!;
      expect(canvas.width).toBeGreaterThan(width - 80);
      expect(canvas.height).toBeGreaterThanOrEqual(canvas.width - 1);
      expect(controls.y).toBeGreaterThanOrEqual(canvas.y + canvas.height - 1); // below, not over the model
      // #268: folded, the controls are one bar – the toggle and fullscreen.
      await expect(page.getByRole('button', { name: texts.viewer.controls.fullscreen })).toBeVisible();
      await toggle.click();
      // #280: one pad – the four directions rotate, and pan once its middle switch is on.
      await expect(page.getByRole('button', { name: texts.viewer.controls.rotateUp })).toBeVisible();
      await page.getByRole('button', { name: texts.viewer.controls.panMode }).click();
      await expect(page.getByRole('button', { name: texts.viewer.controls.panUp })).toBeVisible();
      await expect(page.getByRole('button', { name: texts.viewer.controls.rotateUp })).toHaveCount(0);
      // VUI: the comboboxes sit above the model, not over it.
      const texture = (await page.getByRole('combobox', { name: texts.viewer.textures.label }).boundingBox())!;
      expect(texture.y + texture.height).toBeLessThanOrEqual(canvas.y + 1);
      // #268: opened, the whole panel (pads) still covers at most a minor part of the model (both
      // measured now: opening may have scrolled the page).
      const open = (await page.getByRole('group', { name: texts.viewer.controls.group }).boundingBox())!;
      canvas = (await sceneCanvas(page).boundingBox())!;
      const covered =
        Math.max(0, Math.min(canvas.x + canvas.width, open.x + open.width) - Math.max(canvas.x, open.x)) *
        Math.max(0, Math.min(canvas.y + canvas.height, open.y + open.height) - Math.max(canvas.y, open.y));
      expect(covered / (canvas.width * canvas.height)).toBeLessThan(0.25);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBe(0);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
    },
  );
}

/** A PNG of the scene canvas, to tell whether a keyboard command moved the camera. */
/**
 * The scene's own picture. The overlays over the canvas (comboboxes, "Vzhled", view cube; `data-scene-overlay`) are
 * hidden for the shot: on the stack 2 px of the palette icon came out different in every element shot, which kept
 * `settledShot` from ever settling (VUI R4), and a turned cube must not stand in for a moved camera.
 */
const canvasShot = async (page: Page) => {
  const overlays = page.locator('[data-scene-overlay]');
  const show = (visibility: string) =>
    overlays.evaluateAll((els, v) => els.forEach((el) => ((el as HTMLElement).style.visibility = v)), visibility);
  await show('hidden');
  try {
    return (await sceneCanvas(page).screenshot()).toString('base64');
  } finally {
    await show('');
  }
};

/**
 * #268 DEVCR m3: the area and preset flights take 1.5 s. A "before" shot taken mid-flight would let a no-op command
 * pass `not.toBe(before)`, so wait until two shots in a row are equal (the camera stopped) and return that picture.
 */
const settledShot = async (page: Page) => {
  let last = await canvasShot(page);
  let settled = last;
  await expect
    .poll(
      async () => {
        settled = last;
        last = await canvasShot(page);
        return last === settled;
      },
      { message: 'the scene did not stop moving', intervals: [250], timeout: 15_000 },
    )
    .toBe(true);
  return last;
};

// #268 keyboard only on the seeded model: from the area combobox Tab walks the rest of the stage (appearance, the view
// cube's faces and arrows, the panel – closed by default since #280, opened here from the keyboard) and leaves it, Shift+Tab comes back to the canvas (no trap either way), the canvas keys pan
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
    await expect(page.getByRole('button', { name: texts.viewer.controls.focusArea })).toBeHidden();
    await panelToggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: texts.viewer.controls.hide })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await areaCombobox(page, texts.viewer.areas.label).focus();

    // Tab from the combobox walks the rest of the stage and leaves it; nothing is visited twice.
    const here = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const name = el ? `${el.tagName}:${el.getAttribute('aria-label') ?? el.textContent ?? ''}` : '';
        return { name, inStage: !!el?.closest('[data-tip-bounds]') };
      });
    const visited: string[] = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const { name, inStage } = await here();
      if (!inStage) break;
      visited.push(name);
    }
    expect((await here()).inStage, 'Tab never left the stage').toBe(false);
    expect(new Set(visited).size, `visited twice: ${visited.join(' | ')}`).toBe(visited.length);
    expect(visited).toContain(`BUTTON:${texts.viewer.appearance.show}`);
    for (const axis of ['+X', '−X', '+Y', '−Y', '+Z', '−Z']) {
      expect(visited).toContain(`BUTTON:${texts.viewer.controls.viewFrom.replace('{axis}', axis)}`);
    }
    // #280: the cube's four arrows, each named by the view it leads to ("Vlevo: pohled z …").
    for (const arrow of Object.values(texts.viewer.controls.neighbour)) {
      const prefix = `BUTTON:${arrow.slice(0, arrow.indexOf('{axis}'))}`;
      expect(visited.filter((name) => name.startsWith(prefix))).toHaveLength(1);
    }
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
    await expect.poll(() => canvasShot(page), { message: 'Shift+← did not pan' }).not.toBe(before);
    before = await settledShot(page);
    await page.keyboard.press('h');
    await expect.poll(() => canvasShot(page), { message: 'H did not show the +Y view' }).not.toBe(before);
    before = await settledShot(page);
    await page.keyboard.press('Shift+B');
    await expect.poll(() => canvasShot(page), { message: 'Shift+B did not show the −X view' }).not.toBe(before);

    // O flies back to the selected area (CAM's focusSelectedArea): one more arrival, the highlight is not redrawn.
    await page.keyboard.press('o');
    await expect.poll(async () => (await areaFocusArrivals(page)).length, { timeout: 15_000 }).toBe(2);
    // The same from the panel button, reached with Tab and pressed with Enter.
    const focusButton = page.getByRole('button', { name: texts.viewer.controls.focusArea });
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
// that axis, and then that face is the one in front (the middle of the cube belongs to it). #280: looking straight at
// a face the others are behind it – its edges (mouse) and the arrows around the cube (mouse, keyboard) lead on.
test(
  'the view cube: a face shows the model from its axis and then faces the viewer',
  // In every engine (DEVCR m6): the faces are CSS 3D (preserve-3d, backface-visibility), hit-tested by each browser.
  { tag: ['@models', '@cross-browser', '@stack'] },
  async ({ page, context, browserName }) => {
    // Headless Firefox on the GPU-less runner has no WebGL 2 (see the test above): no scene, so no cube to press.
    test.skip(browserName === 'firefox', 'no WebGL 2 in headless Firefox on the runner');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useSession(context, 'alice');
    await page.goto(seededPath());
    await expectTexturedModel(page);
    const cube = page.getByRole('group', { name: texts.viewer.controls.viewCube });
    // An element shot of the canvas (taller than the window) scrolls the page; the cube sits at the stage's top edge,
    // so it is brought fully into view before every hit test and press (VUI R4).
    const showCube = () => cube.evaluate((root) => root.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    const frontFace = () =>
      cube.evaluate((root) => {
        root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const box = root.querySelector('[data-testid="view-cube"]')!.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit?.getAttribute('aria-label') ?? null;
      });
    const name = (axis: string) => texts.viewer.controls.viewFrom.replace('{axis}', axis);
    // The default view looks from the front left: +Z is in the middle of the cube.
    expect(await frontFace()).toBe(name('+Z'));
    const before = await settledShot(page);
    // The −X face is visible on the left in the default view: press it where it is drawn – and that point must be
    // the face itself, not the canvas, another face or an overlay (a face that looks pressable but is not).
    await showCube();
    // Exact: the left arrow is named after the same view ("Vlevo: pohled z −X", #280).
    const minusX = (await cube.getByRole('button', { name: name('−X'), exact: true }).boundingBox())!;
    const press = { x: minusX.x + minusX.width / 3, y: minusX.y + minusX.height / 2 };
    const hit = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element ? (element.getAttribute('aria-label') ?? `${element.tagName}.${element.className}`) : null;
    }, press);
    expect(hit, `what lies at the −X face (${Math.round(press.x)}, ${Math.round(press.y)})`).toBe(name('−X'));
    await page.mouse.click(press.x, press.y);
    await expect.poll(frontFace, { message: 'the cube did not turn with the camera' }).toBe(name('−X'));
    await expect.poll(() => canvasShot(page), { message: 'the −X face did not move the camera' }).not.toBe(before);
    // #280: straight at −X no other face can be pressed. The right edge of the face in front leads to +Z…
    // The edges are pointer targets only (hidden from assistive technology: the arrows are the same commands).
    const edge = async (side: 'up' | 'left' | 'right' | 'down', axis: string) => {
      const strip = cube.locator(`[data-edge="${side}"]`);
      await expect(strip).toHaveAttribute('aria-label', texts.viewer.controls.edge[side].replace('{axis}', axis));
      await expect(strip).toHaveAttribute('aria-hidden', 'true');
      return strip;
    };
    const arrow = (side: 'up' | 'left' | 'right' | 'down', axis: string) =>
      cube.getByRole('button', { name: texts.viewer.controls.neighbour[side].replace('{axis}', axis), exact: true });
    await showCube();
    await (await edge('right', '+Z')).click();
    await expect.poll(frontFace, { message: 'the right edge of −X did not lead to +Z' }).toBe(name('+Z'));
    // …and from +Z every neighbour is one step away, by mouse (arrow) and by keyboard (Enter on an arrow), each time
    // back through the edge or arrow that the new view offers.
    await showCube();
    await arrow('up', '+Y').click();
    await expect.poll(frontFace, { message: 'the up arrow of +Z did not lead to +Y' }).toBe(name('+Y'));
    await showCube();
    // Over the top and back: up from +Z arrives with +Z below (not the fixed top view), so the bottom edge returns.
    await (await edge('down', '+Z')).click();
    await expect.poll(frontFace, { message: 'the bottom edge of +Y did not lead back to +Z' }).toBe(name('+Z'));
    await arrow('left', '−X').focus();
    await page.keyboard.press('Enter');
    await expect.poll(frontFace, { message: 'Enter on the left arrow of +Z did not lead to −X' }).toBe(name('−X'));
    await expect(arrow('left', '−Z')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(frontFace, { message: 'Enter on the left arrow of −X did not lead to −Z' }).toBe(name('−Z'));
    // Under the model and back up, by keyboard: the up arrow of −Y then names the face it came from.
    await arrow('down', '−Y').focus();
    await page.keyboard.press('Enter');
    await expect.poll(frontFace, { message: 'Enter on the down arrow of −Z did not lead to −Y' }).toBe(name('−Y'));
    await arrow('up', '−Z').focus();
    await page.keyboard.press('Enter');
    await expect.poll(frontFace, { message: 'Enter on the up arrow of −Y did not lead back to −Z' }).toBe(name('−Z'));
    // A drag beside the cube (not on a face) still turns the model.
    const moved = await settledShot(page);
    await showCube();
    const box = (await cube.boundingBox())!;
    await page.mouse.move(box.x - 40, box.y + box.height + 40);
    await page.mouse.down();
    await page.mouse.move(box.x - 140, box.y + box.height + 60, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() => canvasShot(page), { message: 'a drag next to the cube did not turn the model' })
      .not.toBe(moved);
  },
);
