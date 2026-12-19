// FE-04 / #39 / #20: for every story axe in the light and the dark mode and no horizontal scrolling at 320 CSS px (as
// in @mish/ui), and for stories tagged `webgl-render` proof that the model was really drawn: the viewer reports the
// rendered model (data-rendered-model, set with the `mish:model-rendered` perf mark) and a screenshot of the canvas
// shows the model, not an empty stage. Full Chromium (test-runner-jest.config.js): the headless shell has no WebGL.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

/**
 * #305: the view cube is really painted. A face that looks at the camera must change the pixels where it lies – WebKit
 * once painted only the face with no turn (the others were hit-testable but invisible). Which faces look at the
 * camera comes from the computed transforms (the cube's and the face's, multiplied), not from anything the viewer
 * writes; "painted" is a screenshot of the cube against one with the cube hidden. Returns the problems found.
 */
async function cubePaint(page: Page): Promise<string[]> {
  const faces = await page.evaluate(() => {
    type Matrix = number[]; // column-major 4 × 4, as matrix3d() lists it
    const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const matrixOf = (el: Element): Matrix => {
      const value = getComputedStyle(el).transform;
      if (value === 'none') return IDENTITY;
      const numbers = value
        .slice(value.indexOf('(') + 1, -1)
        .split(',')
        .map(Number);
      if (value.startsWith('matrix3d')) return numbers;
      const [a, b, c, d, e, f] = numbers as [number, number, number, number, number, number];
      return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1];
    };
    const multiply = (a: Matrix, b: Matrix): Matrix =>
      Array.from({ length: 16 }, (_, i) => {
        const row = i % 4;
        const col = Math.floor(i / 4);
        return [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + row]! * b[col * 4 + k]!, 0);
      });
    const cube = document.querySelector('[data-testid="view-cube"]');
    if (!cube) return null;
    return [...cube.querySelectorAll<HTMLElement>('button[data-axis]')].map((face) => {
      const total = multiply(matrixOf(cube), matrixOf(face));
      const r = face.getBoundingClientRect();
      // Where the face's own +z (its outward normal) points on the screen: z > 0 is towards the viewer. Its outline
      // is a parallelogram (the cube is drawn without perspective): the middle, and half its two sides.
      const [halfW, halfH] = [face.offsetWidth / 2, face.offsetHeight / 2];
      return {
        axis: face.dataset['axis']!,
        facing: total[10]!,
        hidden: getComputedStyle(face).clipPath !== 'none',
        cx: r.x + r.width / 2,
        cy: r.y + r.height / 2,
        ux: total[0]! * halfW,
        uy: total[1]! * halfW,
        vx: total[4]! * halfH,
        vy: total[5]! * halfH,
      };
    });
  });
  if (!faces) return ['[cube] no view cube in the story'];
  // The faces turned away take no part: not painted and out of the pointer's reach (data-away in the stylesheet).
  const wrong = faces.flatMap((f) =>
    f.facing <= -0.35 && !f.hidden ? [`[cube] the face ${f.axis} is turned away but not hidden`] : [],
  );
  const looking = faces.filter((f) => f.facing >= 0.35);
  if (looking.length === 0) return ['[cube] no face looks at the camera (is the cube open?)'];
  if (faces.some((f) => f.facing >= 0.35 && f.hidden)) wrong.push('[cube] a face that looks at the camera is hidden');
  const box = await page.getByRole('group', { name: 'Pohledy z os X, Y a Z' }).boundingBox();
  if (!box) return ['[cube] the cube has no box'];
  await page.mouse.move(0, 0);
  const clip = {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: Math.ceil(box.width),
    height: Math.ceil(box.height),
  };
  const cube = page.getByTestId('view-cube');
  const withCube = (await page.screenshot({ clip })).toString('base64');
  await cube.evaluate((el) => (el.style.visibility = 'hidden'));
  const without = (await page.screenshot({ clip })).toString('base64');
  await cube.evaluate((el) => (el.style.visibility = ''));
  const changed = await page.evaluate(
    async ({ a, b, rects, origin }) => {
      const pixels = async (data: string) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return { data: ctx.getImageData(0, 0, bitmap.width, bitmap.height), scale: bitmap.width / origin.width };
      };
      const [withCube, without] = await Promise.all([pixels(a), pixels(b)]);
      const { width, height } = withCube.data;
      const SIDE_SAMPLES = 24;
      const hit = (x: number, y: number) => {
        // A pixel of the outline or next to it (anti-aliasing of a slanted line) differs with the cube shown.
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const px = Math.round(x * withCube.scale) + dx;
            const py = Math.round(y * withCube.scale) + dy;
            if (px < 0 || py < 0 || px >= width || py >= height) continue;
            const i = (py * width + px) * 4;
            if ([0, 1, 2].some((k) => Math.abs(withCube.data.data[i + k]! - without.data.data[i + k]!) > 8))
              return true;
          }
        }
        return false;
      };
      return rects.map((q) => {
        // The face's border runs along the four sides of its parallelogram (p = middle + s · u + t · v, |s|, |t| ≤ 1),
        // half a pixel inside. A face painted in the wrong place (the bug) changes the pixels elsewhere, not these.
        const lu = Math.hypot(q.ux, q.uy);
        const lv = Math.hypot(q.vx, q.vy);
        const sides = [
          { fixed: 'u' as const, at: 1 },
          { fixed: 'u' as const, at: -1 },
          { fixed: 'v' as const, at: 1 },
          { fixed: 'v' as const, at: -1 },
        ].map(({ fixed, at }) => {
          let changed = 0;
          for (let k = 0; k < SIDE_SAMPLES; k++) {
            const along = -0.9 + (1.8 * k) / (SIDE_SAMPLES - 1);
            const s = fixed === 'u' ? at * (1 - 1 / lu) : along;
            const t = fixed === 'v' ? at * (1 - 1 / lv) : along;
            if (hit(q.cx + s * q.ux + t * q.vx - origin.x, q.cy + s * q.uy + t * q.vy - origin.y)) changed++;
          }
          return changed / SIDE_SAMPLES;
        });
        return Math.min(...sides);
      });
    },
    { a: withCube, b: without, rects: looking, origin: { ...clip } },
  );
  return wrong.concat(
    looking.flatMap((face, i) =>
      changed[i]! < 0.7
        ? [
            `[cube] the face ${face.axis} looks at the camera but its outline is not painted (${Math.round(changed[i]! * 100)} % of its worst side)`,
          ]
        : [],
    ),
  );
}

/**
 * #453: the views the `dot-inside` stories are checked from (keys on the canvas, with reduced motion the presets jump):
 * the start view, the axis views from the front, the side, the back and the top, and an odd angle turned by arrows.
 */
const DOT_VIEWS: { name: string; keys: string[] }[] = [
  { name: 'start', keys: [] },
  { name: 'front', keys: ['p'] },
  { name: 'side', keys: ['b'] },
  { name: 'back', keys: ['z'] },
  { name: 'top', keys: ['h'] },
  { name: 'turned', keys: ['r', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight'] },
];
/** Share of the pixels within {@link DOT_PROBE_PX} of a dot's centre that must show its area's colour. */
const DOT_COLOUR_SHARE = 0.9;
const DOT_PROBE_PX = 3;
// (relative to the package: test-storybook runs there)
const SHOTS = path.resolve('dist/dot-inside');

/**
 * #453: from each of {@link DOT_VIEWS}, once the dots are those of the area-ID pass for that view (the layer's
 * `data-settled`), every dot lies inside the visible part of its own area: on a screenshot of the canvas without the
 * labels, the pixels around its centre have its area's hue (the closest of the areas' hues; a dark pixel – the
 * background – or a grey one – no area – counts against it). Screenshots with the labels go to dist/dot-inside/.
 */
async function dotsInside(page: Page, storyId: string): Promise<string[]> {
  const problems: string[] = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  mkdirSync(SHOTS, { recursive: true });
  const canvas = page.locator('canvas[role="application"]');
  const settled = () =>
    page.waitForFunction(
      () => document.querySelector('[data-testid="area-callouts"]')?.getAttribute('data-settled') === 'true',
      null,
      { timeout: 15_000 },
    );
  for (const view of DOT_VIEWS) {
    await canvas.focus();
    for (const key of view.keys) await page.keyboard.press(key);
    // The camera stops, the pass runs at rest (≥ 120 ms later): wait for its answer and make sure it stays.
    await page.waitForTimeout(150);
    await settled();
    await page.waitForTimeout(400);
    await settled();
    const box = (await canvas.boundingBox())!;
    const clip = {
      x: Math.ceil(box.x),
      y: Math.ceil(box.y),
      width: Math.floor(box.width),
      height: Math.floor(box.height),
    };
    writeFileSync(path.join(SHOTS, `${storyId}--${view.name}.png`), await page.screenshot({ clip }));
    const dots = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-area-key]')].map((el) => {
        const r = el.getBoundingClientRect();
        return { key: el.dataset['areaKey']!, colour: el.style.getPropertyValue('--callout-dot'), x: r.left, y: r.top };
      }),
    );
    if (!dots.length) {
      problems.push(`[dot-inside] ${view.name}: no label at all`);
      continue;
    }
    // Opacity, not visibility: a callout's parts set their own visibility.
    const hide = page.locator('[data-testid="area-callouts"], [data-scene-overlay], [data-callout-obstacle]');
    await hide.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.opacity = '0')));
    const bare = (await page.screenshot({ clip })).toString('base64');
    await hide.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.opacity = '')));
    const shares = await page.evaluate(
      async ({ data, dots, clip, radius }) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        const px = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        const scale = bitmap.width / clip.width;
        const rgbOf = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
        const at = (x: number, y: number) => {
          const i = (Math.round(y * scale) * bitmap.width + Math.round(x * scale)) * 4;
          return [px[i]!, px[i + 1]!, px[i + 2]!];
        };
        // By hue: the colour less its grey part (the light adds white highlights and darkens the far side). A dark
        // pixel is the background (or a shadow), one without hue is white or grey – neither is an area.
        const hue = (c: number[]) => {
          const grey = Math.min(c[0]!, c[1]!, c[2]!);
          const h = c.map((v) => v - grey);
          const l = Math.hypot(h[0]!, h[1]!, h[2]!) || 1;
          return { h: h.map((v) => v / l), chroma: Math.max(...c) - grey, bright: Math.max(...c) };
        };
        const palette = [...new Set(dots.map((d) => d.colour))].map((hex) => ({ name: hex, h: hue(rgbOf(hex)).h }));
        const closest = (c: number[]) => {
          const { h, chroma, bright } = hue(c);
          if (bright < 60) return 'dark';
          if (chroma < 30) return 'grey';
          let best = 'none';
          let bestGap = Infinity;
          for (const p of palette) {
            const gap = Math.hypot(h[0]! - p.h[0]!, h[1]! - p.h[1]!, h[2]! - p.h[2]!);
            if (gap < bestGap) {
              bestGap = gap;
              best = p.name;
            }
          }
          return best;
        };
        return dots.map((dot) => {
          let own = 0;
          let all = 0;
          for (let dy = -radius; dy <= radius; dy++)
            for (let dx = -radius; dx <= radius; dx++) {
              if (dx * dx + dy * dy > radius * radius) continue;
              all++;
              if (closest(at(dot.x - clip.x + dx, dot.y - clip.y + dy)) === dot.colour) own++;
            }
          return { key: dot.key, share: own / all };
        });
      },
      { data: bare, dots, clip, radius: DOT_PROBE_PX },
    );
    for (const { key, share } of shares)
      if (share < DOT_COLOUR_SHARE)
        problems.push(
          `[dot-inside] ${view.name}: the dot of ${key} is not inside its area (${Math.round(share * 100)} % of its colour)`,
        );
  }
  return problems;
}

/** iPhone 16 (#255, #268): stories tagged `viewport-393` render at this size from the start (their layout is chosen on mount). */
const PHONE = { width: 393, height: 852 };
/** Stories tagged `viewport-640` and `viewport-320` (VUI R2): 1280 × 900 at 200 % zoom, and the smallest phone. */
const VIEWPORTS: Record<string, { width: number; height: number }> = {
  'viewport-393': PHONE,
  'viewport-640': { width: 640, height: 450 },
  'viewport-320': { width: 320, height: 568 },
  /** #452 QA D2: a common small Android width, where the folded camera bar was too wide in Czech. */
  'viewport-360': { width: 360, height: 740 },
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
    if (tags.includes('cube-paint')) problems.push(...(await cubePaint(page)));
    if (tags.includes('dot-inside')) problems.push(...(await dotsInside(page, context.id)));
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
      // A story may switch off a rule its texts cannot meet (#452: the pseudo-locale doubles vowels by position, so a
      // word of a name no longer reads as part of it; the real catalogs are checked by the Czech stories).
      const skipRules = (parameters as { axeDisable?: string[] }).axeDisable ?? [];
      const axe = new AxeBuilder({ page }).withTags(WCAG_TAGS).disableRules([...PAGE_RULES, ...skipRules]);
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
