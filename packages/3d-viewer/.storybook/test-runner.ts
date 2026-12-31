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
  // the middle on a narrow stage, and the open help lies over it: hidden for the shot, so only the model's own colours
  // count.
  const box = await page.locator('canvas[role="application"]').boundingBox();
  if (!box) return 0;
  const clip = { x: box.x + box.width / 4, y: box.y + box.height / 4, width: box.width / 2, height: box.height / 2 };
  // Opacity on the overlays themselves, their own transitions off: nothing of them is left in the shot.
  const overlays = page.locator('[data-scene-overlay], :has(> [data-toggletip-panel])');
  const set = (opacity: '0' | '') =>
    overlays.evaluateAll((els, value) => {
      for (const el of els) Object.assign((el as HTMLElement).style, { transition: value && 'none', opacity: value });
    }, opacity);
  await set('0');
  const png = (await page.screenshot({ clip })).toString('base64');
  await set('');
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
      // Not there to focus: the tools of a stage without a model (#614).
      if (button.closest('[inert]')) continue;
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
  const box = await page.getByRole('group', { name: 'Pohledy na model' }).boundingBox();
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
  // Opacity, as in canvasColours.
  await cube.evaluate((el) => Object.assign(el.style, { transition: 'none', opacity: '0' }));
  const without = (await page.screenshot({ clip })).toString('base64');
  await cube.evaluate((el) => Object.assign(el.style, { transition: '', opacity: '' }));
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
    // Opacity, not visibility: a callout's parts set their own visibility. The canvas loses its focus ring (which
    // would vanish with the canvas and count as the model); the next view focuses it again.
    await canvas.evaluate((el) => el.blur());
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

/** #454: the views the `callouts-outside` stories are checked from (a subset of {@link DOT_VIEWS}). */
const OUTSIDE_VIEWS = DOT_VIEWS.filter((view) => ['start', 'side', 'top'].includes(view.name));
const OUTSIDE_SHOTS = path.resolve('dist/callouts-outside');
/** A pixel that changes by more than this (in any channel) when the canvas is hidden shows the model. */
const MODEL_PIXEL = 24;
/**
 * #454 (DEVCR M1): how much of the model's extent a slanted line may run over, measured along the side it leaves by
 * (across for left and right, down for up and down), plus {@link LEADER_SLACK_PX}. The layout lets a chip go to a side
 * only when its dot is in the half of the model facing it, with 15 % of the extent through the dot as slack: the line
 * then crosses at most 50 % + 15 % of that extent before it leaves the model, and the extent through the dot is at most
 * the model's whole extent. A line out through the far side (across the whole model) runs over 85 % or more.
 */
const LEADER_RUN = 0.65;
const LEADER_SLACK_PX = 4;

/**
 * #454: from each of {@link OUTSIDE_VIEWS}, once the layout is that of the area-ID pass for the view (`data-settled`):
 * - no chip placed outside the model (`data-outside`) covers any of it;
 * - no slanted line runs over more of the model than {@link LEADER_RUN} of its extent on that axis.
 * The model is where the canvas shows something: a screenshot without the labels and the chrome is compared pixel by
 * pixel with one where the canvas is hidden too (no assumption about the stage's background). Screenshots with the
 * labels go to dist/callouts-outside/, with the number of chips outside in the name. The lines' ends are checked by
 * the stories' play functions.
 */
async function calloutsOutside(page: Page, storyId: string): Promise<string[]> {
  const problems: string[] = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  mkdirSync(OUTSIDE_SHOTS, { recursive: true });
  const canvas = page.locator('canvas[role="application"]');
  const settled = () =>
    page.waitForFunction(
      () => document.querySelector('[data-testid="area-callouts"]')?.getAttribute('data-settled') === 'true',
      null,
      { timeout: 15_000 },
    );
  for (const view of OUTSIDE_VIEWS) {
    await canvas.focus();
    for (const key of view.keys) await page.keyboard.press(key);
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
    const chips = await page.evaluate(() => {
      const layer = document.querySelector('[data-testid="area-callouts"]')!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>('[data-area-key][data-outside]')].map((el) => {
        const r = el.lastElementChild!.getBoundingClientRect();
        const line = document.querySelector(`svg line[data-leader="${CSS.escape(el.dataset['areaKey']!)}"]`)!;
        const at = (name: string) => Number(line.getAttribute(name));
        return {
          key: el.dataset['areaKey']!,
          side: el.dataset['outside']!,
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          line: [layer.left + at('x1'), layer.top + at('y1'), layer.left + at('x2'), layer.top + at('y2')],
        };
      });
    });
    const all = await page.locator('[data-area-key]').count();
    writeFileSync(
      path.join(OUTSIDE_SHOTS, `${storyId}--${view.name}--${chips.length}-of-${all}-outside.png`),
      await page.screenshot({ clip }),
    );
    if (!all) problems.push(`[outside] ${view.name}: no label at all`);
    if (!chips.length) continue;
    // Opacity, not visibility: a callout's parts set their own visibility. The canvas loses its focus ring (which
    // would vanish with the canvas and count as the model); the next view focuses it again.
    await canvas.evaluate((el) => el.blur());
    const hide = page.locator('[data-testid="area-callouts"], [data-scene-overlay], [data-callout-obstacle]');
    await hide.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.opacity = '0')));
    const bare = (await page.screenshot({ clip })).toString('base64');
    await canvas.evaluate((el) => (el.style.opacity = '0'));
    const empty = (await page.screenshot({ clip })).toString('base64');
    await canvas.evaluate((el) => (el.style.opacity = ''));
    await hide.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.opacity = '')));
    const found = await page.evaluate(
      async ({ bare, empty, chips, clip, threshold }) => {
        const decode = async (data: string) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(bitmap, 0, 0);
          return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        };
        const [a, b] = await Promise.all([decode(bare), decode(empty)]);
        const scale = a.width / clip.width;
        // The model, in CSS px of the clip.
        const model = (x: number, y: number) => {
          const px = Math.round(x * scale);
          const py = Math.round(y * scale);
          if (px < 0 || py < 0 || px >= a.width || py >= a.height) return false;
          const i = (py * a.width + px) * 4;
          return [0, 1, 2].some((k) => Math.abs(a.data[i + k]! - b.data[i + k]!) > threshold);
        };
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        // (Not the outermost pixels: the stage's own edge.)
        for (let y = 3; y < clip.height - 3; y++)
          for (let x = 3; x < clip.width - 3; x++)
            if (model(x, y)) {
              left = Math.min(left, x);
              right = Math.max(right, x);
              top = Math.min(top, y);
              bottom = Math.max(bottom, y);
            }
        return chips.map((chip) => {
          let covered = 0;
          for (let y = Math.ceil(chip.y - clip.y + 1); y < chip.y - clip.y + chip.height - 1; y++)
            for (let x = Math.ceil(chip.x - clip.x + 1); x < chip.x - clip.x + chip.width - 1; x++)
              if (model(x, y)) covered++;
          // The line's run over the model, along the axis of its side (1/4 px steps).
          const [x1, y1, x2, y2] = chip.line.map((v, i) => v - (i % 2 ? clip.y : clip.x)) as [
            number,
            number,
            number,
            number,
          ];
          const across = chip.side === 'left' || chip.side === 'right';
          const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 4);
          let run = 0;
          for (let i = 0; i < steps; i++) {
            const t = (i + 0.5) / steps;
            if (model(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) run += Math.abs(across ? x2 - x1 : y2 - y1) / steps;
          }
          const extent = across ? right - left + 1 : bottom - top + 1;
          return { key: chip.key, covered, run: Math.round(run), extent };
        });
      },
      { bare, empty, chips, clip, threshold: MODEL_PIXEL },
    );
    for (const { key, covered, run, extent } of found) {
      if (covered > 0)
        problems.push(`[outside] ${view.name}: the chip of ${key} outside the model covers ${covered} of its pixels`);
      if (run > LEADER_RUN * extent + LEADER_SLACK_PX)
        problems.push(`[outside] ${view.name}: the line of ${key} runs ${run} px over the model (extent ${extent} px)`);
    }
  }
  return problems;
}

/**
 * #668: in a window lower than the stage, the option the keyboard is on is whole in the window and in its list after
 * every key that moves it, also when the list or the page was scrolled away meanwhile; with the option already in sight
 * the page stays where it is. Real keys: the browser itself scrolls the page to the text box on typing and on Tab.
 */
async function areaKeysInSight(page: Page): Promise<string[]> {
  const problems: string[] = [];
  const search = page.locator('[data-area-search]');
  const state = () =>
    search.evaluate(async (input) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const option = document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
      if (!option) return { text: 'no option', off: Infinity, y: window.scrollY };
      const at = option.getBoundingClientRect();
      const list = option.closest('[role="listbox"]')!.getBoundingClientRect();
      const top = Math.max(0, list.top);
      const bottom = Math.min(window.innerHeight, list.bottom);
      return { text: option.textContent, off: Math.max(top - at.top, at.bottom - bottom), y: window.scrollY };
    });
  const check = async (step: string) => {
    const { text, off } = await state();
    if (off > 1) problems.push(`[area-keys] ${step}: "${text}" is ${Math.round(off)} px out of sight`);
  };
  const press = async (step: string, key: string) => {
    await page.keyboard.press(key);
    await check(step);
  };
  const pageTo = (top: number) => page.evaluate((y) => window.scrollTo(0, y), top);

  await pageTo(0);
  await search.focus();
  // Without the focus every key below goes elsewhere: say what the search looked like instead.
  const unfocused = await search.evaluate((input) =>
    document.activeElement === input
      ? null
      : [
          `shown: ${input.checkVisibility()}`,
          `inert: ${!!input.closest('[inert]')}`,
          `focus on: ${document.activeElement?.tagName}`,
          // The rail is inert with a lost context or no model.
          `viewer: ${input.closest('[data-viewer-state]')?.getAttribute('data-viewer-state')}`,
        ].join(', '),
  );
  if (unfocused) return [`[area-keys] the search did not take the focus (${unfocused})`];
  const last = (await page.locator('[role="option"]').count()) - 1;
  for (let i = 0; i <= last; i++) await press(`ArrowDown ${i + 1}`, 'ArrowDown');
  await pageTo(0);
  await press('ArrowDown on the last option, the page scrolled away', 'ArrowDown');
  const { y } = await state();
  await press('ArrowUp', 'ArrowUp');
  if ((await state()).y !== y) problems.push('[area-keys] the page moved though the option was in sight');
  await pageTo(100_000);
  await press('ArrowUp, the page scrolled to its end', 'ArrowUp');
  await press('typing, the list scrolled down', 'o');
  await pageTo(0);
  await press('typing, the page scrolled away', 'b');
  await press('Backspace', 'Backspace');
  for (let i = 0; i < last; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+Tab');
  await pageTo(0);
  await press('Tab back to the list', 'Tab');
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
    if (tags.includes('callouts-outside')) problems.push(...(await calloutsOutside(page, context.id)));
    if (tags.includes('parts-over-main')) problems.push(...(await partsOverMain(page, context.id)));
    if (tags.includes('area-keys')) problems.push(...(await areaKeysInSight(page)));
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

// ---- #455: the areas texture over the main texture (tag `parts-over-main`) ----

// (relative to the package: test-storybook runs there)
const PARTS_SHOTS = path.resolve('dist/parts-over-main');

/**
 * #455: the canvas with the areas texture as it is (A), with "Průhledná proti hlavní textuře" (B), with the main
 * texture alone (M) and as it is again (A2), from the same view. Inside the middle of the sphere: where A shows the white
 * between the areas, B shows M; where A shows an area, B shows the same (or the area's colour); B has no light pixel
 * (the white of the areas texture bled into an area's edge would be one – a rim) and every pixel of B is a mix, in
 * linear light, of M there with one of the areas' colours (a JPEG's pale fringe or speck is not; JPEG noise inside an
 * area, drawn as A draws it away from the white, is exempt); A2 is
 * A again (switching back restores the plain map). Over the main texture, the main texture shown and the areas texture
 * again give B again; an area chosen and cleared (the camera turns to it) keeps the areas of "as it is" from that view
 * and no light pixel. Screenshots go to dist/parts-over-main/.
 */
async function partsOverMain(page: Page, storyId: string): Promise<string[]> {
  const problems: string[] = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  mkdirSync(PARTS_SHOTS, { recursive: true });
  const canvas = page.locator('canvas[role="application"]');
  const box = (await canvas.boundingBox())!;
  const clip = {
    x: Math.ceil(box.x),
    y: Math.ceil(box.y),
    width: Math.floor(box.width),
    height: Math.floor(box.height),
  };
  const hide = page.locator('[data-scene-overlay], [data-callout-obstacle]');
  /**
   * The canvas without the overlays, once two takes in a row are the same (the camera at rest, the shader compiled) and
   * differ from `unlike` (over the main texture: the areas texture shows as it is until its coverage is keyed; that
   * wait ends after 3 s, so a picture that stays wrong fails the checks below, not the test's timeout).
   */
  const shot = async (name: string, unlike?: Buffer) => {
    // The row of the selection lies at the bottom of the stage (#668): reaching its button may have scrolled the page.
    await page.evaluate(() => window.scrollTo(0, 0));
    await hide.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.opacity = '0')));
    let previous: Buffer | null = null;
    let png = await page.screenshot({ clip });
    for (let i = 0; i < 40 && (!previous?.equals(png) || (i < 12 && unlike?.equals(png))); i++) {
      await page.waitForTimeout(250);
      previous = png;
      png = await page.screenshot({ clip });
    }
    await hide.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.opacity = '')));
    writeFileSync(path.join(PARTS_SHOTS, `${storyId}--${name}.png`), png);
    return png;
  };
  // By keyboard, so the runner's focus checks afterwards still see keyboard focus (tooltips show on :focus-visible).
  const mode = (value: 'as-is' | 'over-main') =>
    page.getByRole('combobox', { name: 'Textura oblastí' }).selectOption(value);
  /** The textures of the panel: `key` moves from the shown one to the other one, which chooses it. */
  const texture = async (key: 'ArrowUp' | 'ArrowDown') => {
    await page.getByRole('group', { name: 'Textura modelu' }).getByRole('radio', { checked: true }).focus();
    await page.keyboard.press(key);
  };

  const asIs = await shot('as-is');
  await page.getByRole('button', { name: 'Zobrazit vzhled' }).focus();
  await page.keyboard.press('Enter');
  await mode('over-main');
  const over = await shot('over-main', asIs);
  await texture('ArrowUp'); // Povrch, the main texture
  const main = await shot('main');
  await texture('ArrowDown'); // Pásy, the areas texture
  const overAfterMain = await shot('over-after-main', main);
  await mode('as-is');
  const again = await shot('as-is-again');
  // Last (choosing an area turns the camera to it): over the main texture, an area chosen in the list (the first,
  // "Severní čepička") and the choice cleared – the areas must come back; compared with "as it is" from that view.
  await mode('over-main');
  await page.getByRole('combobox', { name: 'Oblasti modelu' }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const highlight = await shot('highlight');
  await page.getByRole('button', { name: 'Zrušit výběr oblasti' }).focus();
  await page.keyboard.press('Enter');
  const overAfterHighlight = await shot('over-after-highlight', highlight);
  await mode('as-is');
  const asIsTurned = await shot('as-is-turned', overAfterHighlight);
  await page.getByRole('button', { name: 'Skrýt vzhled' }).focus();
  await page.keyboard.press('Enter');
  // The runner's tooltip check focuses every button: one that is focused already would get no focus event.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  const result = await page.evaluate(
    async ({ shots }) => {
      const decode = async (data: string) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return { w: bitmap.width, h: bitmap.height, px: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
      };
      const [a, b, m, a2, bh, bm, at2] = await Promise.all(shots.map(decode));
      const { w, h } = a!;
      const at = (img: { px: Uint8ClampedArray }, x: number, y: number) => {
        const i = (y * w + x) * 4;
        return [img.px[i]!, img.px[i + 1]!, img.px[i + 2]!];
      };
      const light = (c: number[]) => Math.min(...c) > 140;
      // An area: coloured, up to pale ones such as #8e9fe7 or #87ffc2 (darkest channel 142 and 135).
      // The stage itself is coloured (#1001): its pixels are no area. `m` is the take of the main texture, `edge` keeps
      // away from the rounded corners, which show the page behind it.
      const edge = 16;
      const background = at(m!, edge, edge);
      const kind = (c: number[]) =>
        c.every((v, i) => Math.abs(v - background[i]!) <= 2)
          ? 'back'
          : Math.min(...c) > 230
            ? 'white'
            : Math.max(...c) - Math.min(...c) > 60 && Math.min(...c) <= 200
              ? 'area'
              : 'edge';
      const diff = (p: number[], q: number[]) => Math.max(...p.map((v, i) => Math.abs(v - q[i]!)));
      // The middle of the sphere: its outline on the main texture's take (what differs from the corner, the
      // background), then a square well inside it – no silhouette, no background.
      let [left, top, right, bottom] = [w, h, 0, 0];
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if ((x < edge || x >= w - edge) && (y < edge || y >= h - edge)) continue;
          else if (diff(at(m!, x, y), background) > 30) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
      const side = Math.floor(Math.min(right - left, bottom - top) * 0.6);
      const x0 = Math.floor((left + right - side) / 2);
      const y0 = Math.floor((top + bottom - side) / 2);
      const core = (x: number, y: number, k: string) => {
        for (let dy = -3; dy <= 3; dy++)
          for (let dx = -3; dx <= 3; dx++) if (kind(at(a!, x + dx, y + dy)) !== k) return false;
        return true;
      };
      const n = {
        ...{ all: 0, lightA: 0, lightB: 0, white: 0, whiteMain: 0, area: 0, areaKept: 0, again: 0 },
        afterMain: 0,
        ...{ lightAfterHighlight: 0, areaTurned: 0, areaAfterHighlight: 0 },
        ...{ offMix: 0, worstMix: 0, worstAt: [0, 0, 0, 0, 0] },
      };
      // QA of #455: the areas' colours as drawn (the frequent area colours of "as it is", 16 levels a channel); over
      // the main texture every pixel must be a mix, in linear light, of the main texture there and one of them – a
      // pale fringe or a JPEG speck is not (it is lighter than both).
      const bins = new Map<number, { n: number; sum: number[] }>();
      let areaPixels = 0;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const c = at(a!, x, y);
          if (kind(c) !== 'area') continue;
          areaPixels++;
          const k = (c[0]! >> 4) * 256 + (c[1]! >> 4) * 16 + (c[2]! >> 4);
          const bin = bins.get(k) ?? { n: 0, sum: [0, 0, 0] };
          bin.n++;
          c.forEach((v, i) => (bin.sum[i]! += v));
          bins.set(k, bin);
        }
      const palette = [...bins.values()]
        .filter((bin) => bin.n >= areaPixels * 0.005)
        .map((bin) => bin.sum.map((v) => v / bin.n));
      /** "As it is" shows white within 6 px (an area's edge is near). */
      const whiteA = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (kind(at(a!, x, y)) === 'white') whiteA[y * w + x] = 1;
      const nearWhite = (x: number, y: number) => {
        for (let v = Math.max(0, y - 6); v <= Math.min(h - 1, y + 6); v++)
          for (let u = Math.max(0, x - 6); u <= Math.min(w - 1, x + 6); u++) if (whiteA[v * w + u]) return true;
        return false;
      };
      const toLin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const toSrgb = (l: number) => 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
      const paletteLin = palette.map((c) => c.map(toLin));
      /** An area's colour as drawn: a pale area's own colour is light too. */
      const pale = (c: number[]) => palette.some((p) => diff(c, p) <= 16);
      /** Between the main texture there and a pale area colour, every channel: a pale area's edge, light, but no rim. */
      const paleEdge = (c: number[], under: number[]) =>
        palette
          .filter(light)
          .some((p) => c.every((v, i) => v >= Math.min(p[i]!, under[i]!) - 16 && v <= Math.max(p[i]!, under[i]!) + 16));
      /** How far `c` is from every mix of `under` (the main texture) with a palette colour (max channel). */
      const offMix = (c: number[], under: number[]) => {
        const [u0, u1, u2] = under.map(toLin) as [number, number, number];
        let best = diff(c, under);
        for (const [p0, p1, p2] of paletteLin as [number, number, number][])
          for (let t = 0.05; t <= 1.0001; t += 0.05) {
            const d = Math.max(
              Math.abs(c[0]! - toSrgb(t * p0 + (1 - t) * u0)),
              Math.abs(c[1]! - toSrgb(t * p1 + (1 - t) * u1)),
              Math.abs(c[2]! - toSrgb(t * p2 + (1 - t) * u2)),
            );
            if (d < best) best = d;
          }
        return best;
      };
      for (let y = y0; y < y0 + side; y++)
        for (let x = x0; x < x0 + side; x++) {
          n.all++;
          const pa = at(a!, x, y);
          const pb = at(b!, x, y);
          if (light(pa)) n.lightA++;
          // A pixel drawn as "as it is" draws it, away from the white between areas, is the area's own (JPEG noise
          // inside an area shows in both); anything else light, or off a mix, is a rim or a speck.
          const own = diff(pb, pa) <= 16 && !nearWhite(x, y);
          // (A pale area's edge over a light main texture is light too: a mix of the two, not a rim.)
          if (light(pb) && !own && !pale(pb) && !paleEdge(pb, at(m!, x, y))) n.lightB++;
          if (diff(pa, at(a2!, x, y)) <= 6) n.again++;
          if (diff(pb, at(bm!, x, y)) <= 6) n.afterMain++;
          const off = own ? 0 : offMix(pb, at(m!, x, y));
          if (off > 40) n.offMix++;
          if (off > n.worstMix) {
            n.worstMix = Math.round(off);
            n.worstAt = [x, y, ...pb];
          }
          // After the highlight (another view): no light pixel, and where "as it is" shows an area, the same.
          const ph = at(bh!, x, y);
          const pt = at(at2!, x, y);
          if (light(ph) && diff(ph, pt) > 16 && !pale(ph) && !paleEdge(ph, at(m!, x, y))) n.lightAfterHighlight++;
          if (Math.max(...pt) - Math.min(...pt) > 60 && !light(pt)) {
            n.areaTurned++;
            if (diff(ph, pt) <= 16) n.areaAfterHighlight++;
          }
          if (core(x, y, 'white')) {
            n.white++;
            if (diff(pb, at(m!, x, y)) <= 16) n.whiteMain++;
          } else if (core(x, y, 'area')) {
            n.area++;
            // As it is, or the area's colour (a JPEG's noisy texels near an edge are un-mixed to it).
            if (diff(pb, pa) <= 16 || palette.some((c) => diff(pb, c) <= 16)) n.areaKept++;
          }
        }
      return n;
    },
    {
      shots: [asIs, over, main, again, overAfterHighlight, overAfterMain, asIsTurned].map((png) =>
        png.toString('base64'),
      ),
    },
  );
  const share = (part: number, whole: number) => (whole ? part / whole : 0);
  if (result.offMix > 0)
    problems.push(
      `[parts-over-main] ${result.offMix} px over the main texture are no mix of it with an area colour (a pale ` +
        `fringe or speck); worst ${result.worstMix} at ${result.worstAt.join(',')}`,
    );
  if (share(result.lightA, result.all) < 0.05)
    problems.push(`[parts-over-main] the areas texture as it is shows little white (${result.lightA} px): wrong view?`);
  if (!result.white || !result.area)
    problems.push(`[parts-over-main] no white (${result.white}) or area (${result.area}) inside`);
  if (result.lightB > 0)
    problems.push(`[parts-over-main] ${result.lightB} light px over the main texture (white or a rim)`);
  if (share(result.whiteMain, result.white) < 0.98)
    problems.push(
      `[parts-over-main] between the areas the main texture shows in ${result.whiteMain}/${result.white} px`,
    );
  if (share(result.areaKept, result.area) < 0.98)
    problems.push(`[parts-over-main] the areas keep their colour in ${result.areaKept}/${result.area} px`);
  if (share(result.again, result.all) < 0.99)
    problems.push(`[parts-over-main] back to "as it is": ${result.again}/${result.all} px as before`);
  // #455 review r2: a highlight cleared, or the main texture and back, must bring the areas back over the main texture.
  if (
    result.lightAfterHighlight > 0 ||
    !result.areaTurned ||
    share(result.areaAfterHighlight, result.areaTurned) < 0.98
  )
    problems.push(
      `[parts-over-main] after a highlight: ${result.lightAfterHighlight} light px, ` +
        `${result.areaAfterHighlight}/${result.areaTurned} area px kept`,
    );
  if (share(result.afterMain, result.all) < 0.99)
    problems.push(
      `[parts-over-main] after the main texture: ${result.afterMain}/${result.all} px as over the main before`,
    );
  return problems;
}
