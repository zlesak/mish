// FE-04 / #39 / #20: for every story axe in the light and the dark mode and no horizontal scrolling at 320 CSS px (as
// in @mish/ui), and for stories tagged `webgl-render` proof that the model was really drawn: the viewer reports the
// rendered model (data-rendered-model, set with the `mish:model-rendered` perf mark) and a screenshot of the canvas
// shows the model, not an empty stage. Full Chromium (test-runner-jest.config.js): the headless shell has no WebGL.
import { AxeBuilder } from '@axe-core/playwright';
import { getStoryContext, type TestRunnerConfig } from '@storybook/test-runner';
import type { Page } from 'playwright';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
// A lone component in Storybook is not a page.
const PAGE_RULES = ['landmark-one-main', 'page-has-heading-one', 'region'];
/** A drawn model has shading; an empty or failed canvas is one flat colour (plus anti-aliasing at the border). */
const MIN_DISTINCT_COLOURS = 50;

/** Distinct colours in a screenshot of the canvas, decoded in the page (no PNG decoder in the repo). */
async function canvasColours(page: Page): Promise<number> {
  // Only the middle of the canvas, where the fitted model is: the control panel overlaps the bottom-right corner
  // and would add colours of its own. The overlays at the top (comboboxes, appearance, view cube, VUI) may reach into
  // the middle on a narrow stage: hidden for the shot, so only the model's own colours count.
  const box = await page.locator('canvas[role="application"]').boundingBox();
  if (!box) return 0;
  const clip = { x: box.x + box.width / 4, y: box.y + box.height / 4, width: box.width / 2, height: box.height / 2 };
  const overlays = page.locator('[data-scene-overlay]');
  await overlays.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.visibility = 'hidden')));
  const png = (await page.screenshot({ clip })).toString('base64');
  await overlays.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.visibility = '')));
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

/**
 * Every icon-button tooltip, shown by keyboard focus, lies inside the scene stage (which clips with overflow: hidden):
 * a clipped tooltip loses the start or the end of its text (DEVCR-V3 T1).
 */
async function clippedTooltips(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const problems: string[] = [];
    for (const button of document.querySelectorAll<HTMLElement>('[data-tip-anchor] button')) {
      if (!button.offsetParent) continue; // panel collapsed or hidden
      if ((button as HTMLButtonElement).disabled) continue; // not focusable ("Zaměřit oblast" without an area)
      button.focus();
      await frame();
      const tip = button.closest('[data-tip-anchor]')?.querySelector<HTMLElement>('[data-tooltip]');
      const bounds = button.closest('[data-tip-bounds]')?.getBoundingClientRect();
      if (!tip || tip.hidden || !bounds) {
        problems.push(`tooltip of "${button.getAttribute('aria-label')}" not shown on focus`);
        continue;
      }
      const r = tip.getBoundingClientRect();
      if (r.left < bounds.left - 0.5 || r.right > bounds.right + 0.5 || r.top < bounds.top - 0.5) {
        problems.push(
          `tooltip "${tip.textContent}" clipped: ${Math.round(r.left)}..${Math.round(r.right)} outside ${Math.round(bounds.left)}..${Math.round(bounds.right)}`,
        );
      }
      button.blur();
    }
    return problems;
  });
}

/** iPhone 16 (#255, #268): stories tagged `viewport-393` render at this size from the start (their layout is chosen on mount). */
const PHONE = { width: 393, height: 852 };
/** Stories tagged `viewport-640` and `viewport-320` (VUI R2): 1280 × 900 at 200 % zoom, and the smallest phone. */
const VIEWPORTS: Record<string, { width: number; height: number }> = {
  'viewport-393': PHONE,
  'viewport-640': { width: 640, height: 450 },
  'viewport-320': { width: 320, height: 568 },
  /** #280: a low window, where a fullscreen stage is at its smallest height. */
  'viewport-low': { width: 800, height: 320 },
};
let defaultViewport: { width: number; height: number } | null = null;

const config: TestRunnerConfig = {
  tags: { skip: ['skip-test'] },
  async preVisit(page, context) {
    defaultViewport ??= page.viewportSize();
    const { tags } = await getStoryContext(page, context);
    const sized = tags.find((tag) => tag in VIEWPORTS);
    if (sized) await page.setViewportSize(VIEWPORTS[sized]!);
    else if (defaultViewport) await page.setViewportSize(defaultViewport);
  },
  async postVisit(page, context) {
    const problems: string[] = [];
    const { tags, parameters } = await getStoryContext(page, context);

    if (tags.includes('webgl-render')) {
      await page.locator('[data-rendered-model]').waitFor({ timeout: 30_000 });
      const marks = await page.evaluate(() => performance.getEntriesByName('mish:model-rendered').length);
      if (marks < 1) problems.push('[webgl] no mish:model-rendered performance mark');
      const colours = await canvasColours(page);
      if (colours < MIN_DISTINCT_COLOURS) problems.push(`[webgl] canvas looks empty (${colours} distinct colours)`);
    }
    if (tags.includes('cube-hover')) {
      // #300: the arrows of the view cube show while the pointer is over the cube's box, whatever WebKit's hit test says.
      // Its CSS 3D parts stay out of WebKit's hit tests for a second or two after the scene overlays were hidden and
      // shown again (what the e2e's settled shots do): the hover then goes to the canvas and is not corrected without
      // another mouse move. So the arrows must not depend on hitting a part of the cube: a native pointer at the empty
      // lower left corner of the box, where only the canvas lies, shows them (and they hide again outside it).
      const space = await page.getByTestId('view-cube').evaluate((el) => {
        const r = el.parentElement!.getBoundingClientRect();
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return { x: r.left + 0.5 * rem, y: r.bottom - 0.5 * rem, outside: r.left - 3 * rem };
      });
      const arrowOpacity = () => page.locator('[data-arrow="left"]').evaluate((el) => getComputedStyle(el).opacity);
      const frames = () =>
        page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        );
      await page.mouse.move(space.outside, space.y);
      await frames();
      if ((await arrowOpacity()) !== '0')
        problems.push('[cube-hover] the arrows are shown with the pointer far from the cube');
      await page.mouse.move(space.x, space.y);
      await frames();
      const opacity = await arrowOpacity();
      if (opacity !== '1')
        problems.push(`[cube-hover] the arrows are not shown (opacity ${opacity}) with the pointer in the cube's box`);
      await page.mouse.move(space.outside, space.y);
      await frames();
      if ((await arrowOpacity()) !== '0')
        problems.push('[cube-hover] the arrows stay shown after the pointer left the box');
    }

    if (tags.includes('settled')) {
      // Settled states only: the viewer reports "idle" only once the active model is on screen (or there is none), so
      // the first match is final – it used to report "idle" for a moment between the scene being ready and the first
      // download, which this wait caught on the slower CI runner (then "expected error, got loading").
      await page
        .locator(
          '[data-viewer-state="idle"], [data-viewer-state="error"], [data-viewer-state="fallback"], [data-viewer-state="unavailable"]',
        )
        .first()
        .waitFor();
      // A story may pin the state it must settle in (an error is not "not available" and vice versa, #50).
      const expected = (parameters as { viewerState?: string }).viewerState;
      const actual = await page.locator('[data-viewer-state]').first().getAttribute('data-viewer-state');
      if (expected && actual !== expected) problems.push(`[state] expected ${expected}, got ${actual}`);
    }

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      // The canvas is drawn by WebGL; axe cannot read colours inside it and must not try (no false contrast hits).
      const axe = new AxeBuilder({ page }).withTags(WCAG_TAGS).disableRules(PAGE_RULES);
      const { violations } = await axe.analyze();
      for (const v of violations) {
        problems.push(
          `[${colorScheme}] ${v.impact} ${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`,
        );
      }
    }

    for (const p of await clippedTooltips(page)) problems.push(`[default width] ${p}`);

    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 320, height: viewport?.height ?? 720 });
    const overflow = await page.evaluate(
      () =>
        new Promise<number>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve(document.documentElement.scrollWidth - document.documentElement.clientWidth),
            ),
          ),
        ),
    );
    if (overflow > 0) problems.push(`[320px] horizontal overflow of ${overflow}px (WCAG 1.4.10)`);
    for (const p of await clippedTooltips(page)) problems.push(`[320px] ${p}`);
    if (viewport) await page.setViewportSize(viewport);

    if (problems.length) throw new Error(`${context.id}:\n${problems.join('\n')}`);
  },
};

export default config;
