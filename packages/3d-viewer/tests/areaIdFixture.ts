import { encodeAreaIdPixel } from '../src/scene/areaRegions';

/**
 * #453: a fixture image of the area-ID pass, drawn as text (one character per pixel, rows from the top): `.` is the
 * background, `-` the model without an area, `A`–`Z` the areas 1–26. What it shows, by area:
 *
 * - A: a concave area (a C opening to the right): its centroid lies in the gap, outside it.
 * - B: a split area – a large block and a small one (the far part of an area seen past the model's edge).
 * - C: a long even strip, 5 pixels high: equally deep along its middle line.
 * - D: a sliver, 2 pixels high: too thin for a dot.
 * - E: cut by the image's right border: the border counts as its edge.
 */
export const AREA_ID_FIXTURE = [
  '........................................',
  '.AAAAAAAAAAAA......BBBBBBBBB.....-------',
  '.AAAAAAAAAAAA......BBBBBBBBB.....-------',
  '.AAAAAAAAAAAA......BBBBBBBBB.....-------',
  '.AAAA..............BBBBBBBBB.....-------',
  '.AAAA..............BBBBBBBBB.....-------',
  '.AAAA..............BBBBBBBBB.....-------',
  '.AAAA..............BBBBBBBBB.....-------',
  '.AAAA..............BBBBBBBBB............',
  '.AAAA..............BBBBBBBBB............',
  '.AAAA...................................',
  '.AAAA.........................BB........',
  '.AAAAAAAAAAAA.................BB........',
  '.AAAAAAAAAAAA...........................',
  '.AAAAAAAAAAAA...........................',
  '..................................EEEEEE',
  '.CCCCCCCCCCCCCCCCCCCCCCCCCCCC.....EEEEEE',
  '.CCCCCCCCCCCCCCCCCCCCCCCCCCCC.....EEEEEE',
  '.CCCCCCCCCCCCCCCCCCCCCCCCCCCC.....EEEEEE',
  '.CCCCCCCCCCCCCCCCCCCCCCCCCCCC.....EEEEEE',
  '.CCCCCCCCCCCCCCCCCCCCCCCCCCCC.....EEEEEE',
  '..................................EEEEEE',
  '.DDDDDDDDDDDDDDDDDDDD.............EEEEEE',
  '.DDDDDDDDDDDDDDDDDDDD...................',
  '........................................',
];

/** The id of a fixture character. */
export const fixtureId = (c: string) => (c === '.' ? 0 : c === '-' ? 0xffff : c.charCodeAt(0) - 64);

/**
 * The fixture as the pass reads it back: RGBA bytes, rows from the bottom (WebGL's order), each pixel's depth from
 * `depth(x, y)` (0–1, linear between the camera's near and far plane; 0.5 by default).
 */
export function fixtureRgba(
  rows: readonly string[] = AREA_ID_FIXTURE,
  depth: (x: number, y: number) => number = () => 0.5,
) {
  const height = rows.length;
  const width = rows[0]!.length;
  const rgba = new Uint8Array(width * height * 4);
  rows.forEach((row, y) =>
    [...row].forEach((c, x) => {
      const id = fixtureId(c);
      rgba.set(id ? encodeAreaIdPixel(id, depth(x, y)) : [0, 0, 0, 0], ((height - 1 - y) * width + x) * 4);
    }),
  );
  return { rgba, width, height };
}
