// #43: areas CSV against its texture mask. Synthetic masks imitate what JPG does to a painted mask (noise of a few
// levels inside an area, a ring of drifted pixels and blends at the edges); the thresholds themselves were measured on
// the real femur masks (M2-14a report), which give no warning.
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import {
  AREA_COLOR_TOLERANCE,
  channelDistance,
  checkAreaColors,
  JPEG_HALO,
  MAX_COLOR_FINDINGS,
  similarAreaColors,
  type Area,
  type RgbaImage,
} from '../src/index.js';

type Rgb = [number, number, number];
const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb;

/** Deterministic noise (xorshift), so a run on a loaded runner gives the same pixels. */
function noise(seed: number) {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1000) / 1000;
  };
}

interface Rect {
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  alpha?: number;
}

/**
 * A mask: white background, rectangles of colour. Like a JPG of a painted mask: most pixels keep the exact colour, a
 * share (`noisy`) drifts by up to ±`jitter`, the one-pixel edge ring drifts by up to `ring`, and with `blend` a
 * one-pixel ring outside mixes the colour with the white background.
 */
function mask(
  size: number,
  rects: Rect[],
  { jitter = 3, noisy = 0.2, ring = 20, blend = false, seed = 7 } = {},
): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  const random = noise(seed);
  const set = (x: number, y: number, [r, g, b]: Rgb, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    data.set([r, g, b, a], (y * size + x) * 4);
  };
  const drift = (c: Rgb, max: number): Rgb => c.map((v) => v + Math.round((random() * 2 - 1) * max)) as Rgb;
  for (const { color, x, y, w, h, alpha = 255 } of rects) {
    const c = rgbOf(color);
    for (let j = -1; j <= h; j++)
      for (let i = -1; i <= w; i++) {
        const outside = i < 0 || j < 0 || i >= w || j >= h;
        const edge = !outside && (i === 0 || j === 0 || i === w - 1 || j === h - 1);
        if (outside) {
          if (!blend) continue;
          const t = random();
          set(x + i, y + j, c.map((v) => Math.round(v * t + 255 * (1 - t))) as Rgb);
        } else if (edge) set(x + i, y + j, drift(c, ring), alpha);
        else set(x + i, y + j, random() < noisy ? drift(c, jitter) : c, alpha);
      }
  }
  return { width: size, height: size, data };
}

const area = (color: string, name = color): Area => ({ color, name });
const codes = (findings: { code: string }[]) => findings.map((f) => f.code);

describe('checkAreaColors (#43)', () => {
  const rects: Rect[] = [
    { color: '#2aff00', x: 10, y: 10, w: 120, h: 100 },
    { color: '#d501fe', x: 150, y: 10, w: 100, h: 120 },
    { color: '#0007ff', x: 10, y: 150, w: 80, h: 80 },
  ];

  it('a mask whose every colour the CSV names, with JPG noise, rings and blends, gives no warning', () => {
    // The CSV colours are 1 off the painted ones, as in the real femur masks (painted 1 off, as JPG keeps it).
    expect(checkAreaColors(mask(400, rects), [area('#2aff00'), area('#d600ff'), area('#0007ff')])).toEqual([]);
  });

  it('edges blended into the background over a realistic share of the picture give no warning', () => {
    // 1000 × 1000 with three areas: the blend rings are about 0.1 % of the picture, spread along the colour ramp to
    // white (the real 4096 × 4096 masks: edge clusters at most 0.022 %).
    const big = rects.map((r) => ({ ...r, x: r.x * 2.5, y: r.y * 2.5, w: r.w * 2.5, h: r.h * 2.5 }));
    expect(
      checkAreaColors(mask(1000, big, { blend: true }), [area('#2aff00'), area('#d600ff'), area('#0007ff')]),
    ).toEqual([]);
  });

  it('a CSV colour the mask does not have is missing; with nothing close in the picture no colour is offered', () => {
    const findings = checkAreaColors(mask(400, rects), [
      area('#2aff00'),
      area('#d600ff'),
      area('#0007ff'),
      area('#808080', 'nic'),
    ]);
    expect(findings).toEqual([
      { code: 'AREA_COLOR_MISSING', severity: 'warning', params: { color: '#808080', name: 'nic' } },
    ]);
  });

  it('a mistyped colour next to a real one is missing and the real colour is offered (the halo does not count)', () => {
    const image = mask(400, [{ color: '#0000fe', x: 20, y: 20, w: 300, h: 300 }]);
    const findings = checkAreaColors(image, [area('#0404e4', 'epiphysis')]);
    expect(findings[0]).toEqual({
      code: 'AREA_COLOR_MISSING_NEAREST',
      severity: 'warning',
      params: { color: '#0404e4', name: 'epiphysis', nearest: '#0000fe' },
    });
  });

  it('a missing colour far from everything offers the closest colour no line names', () => {
    const image = mask(400, [...rects, { color: '#ffe200', x: 150, y: 150, w: 100, h: 100 }]);
    const findings = checkAreaColors(image, [area('#2aff00'), area('#d600ff'), area('#0007ff'), area('#ff0000')]);
    expect(findings).toContainEqual({
      code: 'AREA_COLOR_MISSING_NEAREST',
      severity: 'warning',
      params: { color: '#ff0000', name: '#ff0000', nearest: expect.stringMatching(/^#f[c-f]e[0-3]0[0-3]$/) },
    });
  });

  it('a colour of the mask no line names is reported with its share of the picture', () => {
    const image = mask(400, [...rects, { color: '#ffe200', x: 150, y: 150, w: 100, h: 100 }], { noisy: 0, ring: 0 });
    const findings = checkAreaColors(image, [area('#2aff00'), area('#d600ff'), area('#0007ff')]);
    expect(codes(findings)).toEqual(['AREA_COLOR_UNNAMED']);
    expect(findings[0]!.params).toEqual({ color: '#ffe200', percent: 6.1 });
  });

  it('an unnamed area counts from 0.01 % of the picture in flat pixels (400 × 400: 16), below it is noise', () => {
    const named = [area('#2aff00')];
    const base: Rect = { color: '#2aff00', x: 10, y: 10, w: 100, h: 100 };
    // A w × h block has (w − 1) × (h − 1) flat pixels: its last column and row touch the white background.
    const speck = (w: number, h: number) => ({ color: '#ff00ff', x: 300, y: 300, w, h });
    const flat = { noisy: 0, ring: 0 };
    expect(codes(checkAreaColors(mask(400, [base, speck(5, 4)], flat), named))).toEqual([]);
    expect(codes(checkAreaColors(mask(400, [base, speck(5, 5)], flat), named))).toEqual(['AREA_COLOR_UNNAMED']);
  });

  it('a line of an unnamed colour (an edge blend, however long) is never an area: it has no flat pixels', () => {
    const line = { color: '#808000', x: 0, y: 200, w: 400, h: 1 };
    expect(
      checkAreaColors(mask(400, [{ color: '#2aff00', x: 10, y: 10, w: 100, h: 100 }, line]), [area('#2aff00')]),
    ).toEqual([]);
  });

  it(`pixels drifted up to ${JPEG_HALO} from a named colour are its halo, not an unnamed area`, () => {
    // A heavily compressed mask: the whole area drifts by up to 20 levels, far more than the tolerance.
    const image = mask(400, [{ color: '#2aff00', x: 10, y: 10, w: 300, h: 300 }], { noisy: 0.5, jitter: 20, ring: 20 });
    expect(checkAreaColors(image, [area('#2aff00')])).toEqual([]);
  });

  it('two real areas 20 apart both count as present (a neighbouring named colour is not a competing peak)', () => {
    const image = mask(400, [
      { color: '#ff0000', x: 10, y: 10, w: 300, h: 200 },
      { color: '#eb0000', x: 10, y: 250, w: 100, h: 50 },
    ]);
    expect(checkAreaColors(image, [area('#ff0000'), area('#eb0000')])).toEqual([]);
  });

  it.each([60, 75])(
    'DEVCR M2-14a MAJOR 1: a small area inside a large one 20 apart, real JPG q%i, counts as present',
    (quality) => {
      // 1024 × 1024 (the reviewer's probe): B #2060c0 800², A #2060d4 40² inside it (0.15 %). JPG leaves B's halo 9–24 from A around A; the
      // halo is not flat, A's own pixels are, so A is present (the viewer highlights nearly all of A).
      const size = 1024;
      const data = Buffer.alloc(size * size * 4, 255);
      const paint = (x0: number, y0: number, w: number, color: string) => {
        // A row at a time: a pixel at a time took seconds on a busy machine (#873).
        const row = Buffer.alloc(w * 4, Buffer.from([...rgbOf(color), 255]));
        for (let y = y0; y < y0 + w; y++) data.set(row, (y * size + x0) * 4);
      };
      paint(100, 100, 800, '#2060c0');
      paint(500, 500, 40, '#2060d4');
      const decoded = jpeg.decode(jpeg.encode({ data, width: size, height: size }, quality).data, {
        useTArray: true,
        formatAsRGBA: true,
      });
      let highlighted = 0;
      for (let y = 500; y < 540; y++)
        for (let x = 500; x < 540; x++) {
          const p = (y * size + x) * 4;
          const color = (decoded.data[p]! << 16) | (decoded.data[p + 1]! << 8) | decoded.data[p + 2]!;
          if (channelDistance(color, 0x2060d4) <= AREA_COLOR_TOLERANCE) highlighted++;
        }
      expect(highlighted).toBeGreaterThan(1500);
      expect(checkAreaColors(decoded, [area('#2060c0', 'B'), area('#2060d4', 'A')])).toEqual([]);
    },
  );

  it(`the most frequent colour must be within ${AREA_COLOR_TOLERANCE} per channel, like the viewer's mask`, () => {
    const flat = { noisy: 0, ring: 0 };
    const at = (offset: number) =>
      checkAreaColors(mask(200, [{ color: '#407f40', x: 10, y: 10, w: 150, h: 150 }], flat), [
        area(`#40${(0x7f + offset).toString(16)}40`),
      ]);
    expect(at(AREA_COLOR_TOLERANCE)).toEqual([]);
    expect(codes(at(AREA_COLOR_TOLERANCE + 1))).toContain('AREA_COLOR_MISSING_NEAREST');
  });

  it('an area needs 0.01 % of the picture to be present (200 × 200: 4 pixels)', () => {
    const flat = { noisy: 0, ring: 0 };
    const tiny = (n: number) =>
      checkAreaColors(mask(200, [{ color: '#2aff00', x: 10, y: 10, w: n, h: 1 }], flat), [area('#2aff00')]);
    expect(codes(tiny(3))).toEqual(['AREA_COLOR_MISSING']);
    expect(tiny(4)).toEqual([]);
  });

  it('white and black are background; transparent pixels are outside every area; a named white is an area', () => {
    const image = mask(200, [
      { color: '#000000', x: 0, y: 0, w: 100, h: 200 },
      { color: '#ff00ff', x: 120, y: 10, w: 60, h: 60, alpha: 0 },
    ]);
    expect(checkAreaColors(image, [])).toEqual([]);
    expect(checkAreaColors(image, [area('#ffffff', 'pozadí')])).toEqual([]);
    expect(codes(checkAreaColors(image, [area('#ff00ff')]))).toEqual(['AREA_COLOR_MISSING']);
  });

  it(`at most ${MAX_COLOR_FINDINGS} warnings of a kind, and an empty picture gives none`, () => {
    const many = Array.from({ length: 15 }, (_, i) => area(`#80${(i * 16).toString(16).padStart(2, '0')}80`));
    const findings = checkAreaColors(mask(100, []), many);
    expect(findings).toHaveLength(MAX_COLOR_FINDINGS);
    expect(checkAreaColors({ width: 0, height: 0, data: [] }, many)).toEqual([]);
  });
});

describe('similarAreaColors (#43)', () => {
  it(`colours up to ${2 * AREA_COLOR_TOLERANCE} apart per channel overlap in the viewer, one warning per pair`, () => {
    expect(similarAreaColors([area('#ff0000', 'a'), area('#ef0000', 'b'), area('#00ff00', 'c')])).toEqual([
      {
        code: 'AREA_COLORS_SIMILAR',
        severity: 'warning',
        params: { color: '#ff0000', name: 'a', other: '#ef0000', otherName: 'b' },
      },
    ]);
    expect(similarAreaColors([area('#ff0000'), area('#ee0000')])).toEqual([]);
  });

  it(`at most ${MAX_COLOR_FINDINGS} similar pairs`, () => {
    const close = Array.from({ length: 8 }, (_, i) => area(`#ff00${i.toString(16).padStart(2, '0')}`));
    expect(similarAreaColors(close)).toHaveLength(MAX_COLOR_FINDINGS);
  });
});
