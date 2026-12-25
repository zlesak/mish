// The 3D scene on a page (@mish/3d-viewer): waiting for the drawn model and proving its texture is on screen.
import { expect, type Page } from '@playwright/test';

/** performance mark of @mish/3d-viewer after the first frame with the model (MODEL_RENDERED_MARK). */
export const MODEL_RENDERED = 'mish:model-rendered';
/** performance mark of @mish/3d-viewer after an area highlight was drawn (AREA_HIGHLIGHTED_MARK). */
export const AREA_HIGHLIGHTED = 'mish:area-highlighted';
/** performance mark of @mish/3d-viewer when the camera has arrived at a highlighted area (AREA_FOCUSED_MARK, #268). */
export const AREA_FOCUSED = 'mish:area-focused';
/**
 * The sample model is lit by ambient light only, so its colour variety comes from its texture (a gradient with a grid,
 * packages/3d-viewer/scripts/make-fixture.mjs): untextured it is one flat colour. Same threshold as the viewer's own
 * render check (W9, .storybook/test-runner.ts).
 */
export const MIN_DISTINCT_COLOURS = 50;

/** Can the browser of this page draw a scene at all? Asked of the browser itself, not of the app (headless Firefox on a
 * Linux runner cannot, W14). */
export const hasWebGL2 = (page: Page): Promise<boolean> =>
  page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));

export const sceneCanvas = (page: Page) => page.locator('canvas[role="application"]');

/** Waits until the viewer has drawn `count` models on this page (one per scene visited). */
export async function modelRendered(page: Page, count = 1): Promise<void> {
  await expect
    .poll(() => page.evaluate((mark) => performance.getEntriesByName(mark).length, MODEL_RENDERED), {
      message: 'the viewer did not report a drawn model',
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(count);
}

/** Distinct colours in the middle of the scene canvas (where the fitted model is), decoded in the page. */
export async function canvasColours(page: Page): Promise<number> {
  // The reader's scene sits under the text, outside the first viewport: a clipped screenshot cannot reach past it.
  await sceneCanvas(page).scrollIntoViewIfNeeded();
  const box = await sceneCanvas(page).boundingBox();
  if (!box) return 0;
  const clip = { x: box.x + box.width / 4, y: box.y + box.height / 4, width: box.width / 2, height: box.height / 2 };
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const colours = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) colours.add((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!);
    return colours.size;
  }, png);
}

/** The model is drawn with its texture: the viewer's mark, then a canvas that is not one flat colour. */
export async function expectTexturedModel(page: Page): Promise<void> {
  await modelRendered(page);
  // The texture may arrive a frame after the mark; poll the picture rather than wait a fixed time.
  await expect
    .poll(() => canvasColours(page), { message: 'scene canvas shows no texture (flat colour)', timeout: 15_000 })
    .toBeGreaterThanOrEqual(MIN_DISTINCT_COLOURS);
}

/**
 * Share (0–1) of the pixels in the middle `fraction` of the scene canvas (a square around its centre) whose colour is
 * within `tolerance` per channel of `rgb` – decoded in the page from a screenshot, like {@link canvasColours}.
 */
export async function centreShareOf(
  page: Page,
  rgb: readonly [number, number, number],
  { fraction = 0.12, tolerance = 70 } = {},
): Promise<number> {
  await sceneCanvas(page).scrollIntoViewIfNeeded();
  const box = await sceneCanvas(page).boundingBox();
  if (!box) return 0;
  const side = Math.max(4, Math.min(box.width, box.height) * fraction);
  const clip = { x: box.x + (box.width - side) / 2, y: box.y + (box.height - side) / 2, width: side, height: side };
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(
    async ({ data, rgb, tolerance }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let match = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const near = [0, 1, 2].every((k) => Math.abs(pixels[i + k]! - rgb[k]!) <= tolerance);
        if (near) match++;
      }
      return match / (pixels.length / 4);
    },
    { data: png, rgb, tolerance },
  );
}

/** Details of the camera arrivals at a highlighted area on this page (#268). */
export const areaFocusArrivals = (page: Page) =>
  page.evaluate(
    (mark) =>
      performance.getEntriesByName(mark).map((entry) => (entry as PerformanceMark).detail as Record<string, unknown>),
    AREA_FOCUSED,
  );

/** How many area highlights the viewer has drawn on this page. */
export const areaHighlights = (page: Page): Promise<number> =>
  page.evaluate((mark) => performance.getEntriesByName(mark).length, AREA_HIGHLIGHTED);

/**
 * The texture switch of the models detail (VUI, #857: the textures in the panel of the scene): shows the texture whose
 * name matches, chosen the way a mouse user does. Opens the panel where it is closed.
 */
export async function showTexture(page: Page, name: RegExp, label: string): Promise<void> {
  const radio = page.getByRole('group', { name: label }).getByRole('radio', { name });
  const toggle = page.locator('[data-panel-toggle] button');
  await expect(toggle.or(radio).first()).toBeVisible({ timeout: 30_000 });
  if (!(await radio.isVisible())) await toggle.click();
  await radio.check();
}

/** The search box of the viewer's list of areas (#243, #668), by its label from the viewer catalog. */
export const areaCombobox = (page: Page, label: string) => page.getByRole('combobox', { name: label });

/** Opens the list of areas where it is closed: in a chapter, on a phone and on a narrow stage (#668). */
export async function openAreaList(page: Page, label: string): Promise<void> {
  const toggle = page.locator('[data-panel-toggle="panel"]');
  const box = areaCombobox(page, label);
  // Without WebGL 2 there is no panel and no button, only the plain list.
  await expect(toggle.or(box).first()).toBeVisible({ timeout: 30_000 });
  if (!(await box.isVisible())) await toggle.click();
}

/** The row of the selection in the scene (#668): empty with nothing selected, also in full screen. */
export const selectionRow = (page: Page) => page.locator('[data-selection-row] [role="status"]');

/**
 * Nothing is painted over the row of the selection (#668): every point probed in its text and buttons hits the row
 * itself. A box that does not overlap is not enough – WebKit paints the canvas over an unpositioned element.
 */
export async function expectRowUncovered(page: Page): Promise<void> {
  const row = page.locator('[data-selection-row]');
  await expect
    .poll(() =>
      row.evaluate((element) => {
        element.scrollIntoView({ block: 'center' });
        const probed = [element.querySelector('[role="status"]')!, ...element.querySelectorAll('button')];
        return probed.every((part) => {
          const box = part.getBoundingClientRect();
          return [0.1, 0.5, 0.9].every((x) =>
            [0.2, 0.5, 0.8].every((y) =>
              element.contains(document.elementFromPoint(box.left + box.width * x, box.top + box.height * y)),
            ),
          );
        });
      }),
    )
    .toBe(true);
}

/** Chooses an area in the viewer's list by search and keyboard, the way a keyboard user does. */
export async function chooseArea(page: Page, label: string, area: string): Promise<void> {
  await openAreaList(page, label);
  const box = areaCombobox(page, label);
  await box.fill(area);
  await expect(page.getByRole('option', { name: area, exact: true })).toBeVisible();
  await box.press('ArrowDown');
  await box.press('Enter');
  await expect(selectionRow(page)).toContainText(area);
  // On a phone the panel closes after the choice; elsewhere the whole list comes back.
  if (await box.isVisible()) await box.fill('');
}
