import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import {
  handlePartsCoverMessage,
  parseColour,
  partsCoverage,
  PartsCoverError,
  premultiplyParts,
  PARTS_KEY,
} from '../../src/scene/partsKey';

// #455: the white key that separates areas from the empty surface of an areas texture (the femur prototype's
// thresholds, in sRGB) and the premultiplied coverage built from it with the area colours of the CSV.

const hex = (value: string) =>
  [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16)) as [number, number, number];
const linear = (byte: number) => {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

describe('partsCoverage', () => {
  it('pure white and JPEG-noisy white are empty', () => {
    expect(partsCoverage(255, 255, 255)).toBe(0);
    // 0.93 / 0.95 / 0.94 and a faint chroma noise of a JPEG
    expect(partsCoverage(237, 242, 240)).toBe(0);
    expect(partsCoverage(250, 238, 244)).toBe(0);
  });

  it('saturated, dark and grey areas are areas', () => {
    for (const colour of ['#d22d40', '#2d6fd2', '#2da84a', '#0007ff', '#7500ff', '#808080', '#000000'])
      expect(partsCoverage(...hex(colour)), colour).toBe(1);
  });

  it('every pale colour of the femur CSV is an area thanks to the chroma guard', () => {
    for (const colour of ['#aed8e6', '#e7e592', '#95ffe9', '#87ffc2', '#91fe81', '#8e9fe7', '#e8a757', '#cd8be2'])
      expect(partsCoverage(...hex(colour)), colour).toBe(1);
  });

  it('alpha at or below 10/255 is empty whatever the colour', () => {
    expect(partsCoverage(210, 45, 64, PARTS_KEY.alphaMin)).toBe(0);
    expect(partsCoverage(210, 45, 64, PARTS_KEY.alphaMin + 1)).toBe(1);
  });

  it('an edge texel: a half mix with white is still the area, a faint tint is the white between areas', () => {
    // #d22d40 mixed 50 % with white (in sRGB, as a painted edge or a JPEG makes it): darkest 0.59
    expect(partsCoverage(233, 150, 160)).toBe(1);
    // 15 % of the colour: darkest 0.88, chroma 0.09
    expect(partsCoverage(248, 224, 226)).toBe(0);
    // a pale tint with chroma just over the guard (0.18) is an area however light
    expect(partsCoverage(255, 209, 215)).toBe(1);
    // a light grey on the ramp: partly an area
    const ramp = partsCoverage(196, 196, 196);
    expect(ramp).toBeGreaterThan(0.4);
    expect(ramp).toBeLessThan(0.8);
  });

  it('keys in sRGB, not in linear light (a light grey 0.77 sits on the ramp; in linear, 0.55, it would be an area)', () => {
    const grey = 196;
    expect(partsCoverage(grey, grey, grey)).toBeCloseTo(0.52, 2);
    expect(linear(grey)).toBeLessThan(PARTS_KEY.lo);
  });
});

type Rgb = readonly [number, number, number];
/** A `width` × `height` RGBA image from a colour per texel. */
function image(width: number, height: number, at: (x: number, y: number) => Rgb) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([...at(x, y), 255], (y * width + x) * 4);
  return { rgba, width, height };
}
const WHITE: Rgb = [255, 255, 255];
const toSrgb = (l: number) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
/** The keyed texel at (x, y): its coverage and its colour un-premultiplied (sRGB bytes). */
function texel(img: ReturnType<typeof image>, palette: readonly Rgb[], x: number, y: number) {
  const out = premultiplyParts(img.rgba, img.width, img.height, palette);
  const p = (y * img.width + x) * 4;
  const a = out[p + 3]! / 255;
  return {
    a,
    rgb: a ? [0, 1, 2].map((k) => toSrgb(linear(out[p + k]!) / a)) : [0, 0, 0],
    raw: [...out.slice(p, p + 4)],
  };
}
/** An area of `colour` on the left (x < 8), white on the right, with one column `edge` between them (x = 8). */
const areaEdge = (colour: Rgb, edge: Rgb) => image(16, 16, (x) => (x < 8 ? colour : x === 8 ? edge : WHITE));
const near = (got: number[], want: Rgb, tolerance = 3) => got.every((v, i) => Math.abs(v - want[i]!) <= tolerance);
const RED: Rgb = [210, 45, 64];
const BLUE: Rgb = [45, 111, 210];
const YELLOW: Rgb = [224, 160, 0];

describe('premultiplyParts', () => {
  it('inside an area its exact bytes with alpha 255; the empty surface and a transparent texel transparent black', () => {
    const area = areaEdge(RED, WHITE);
    expect(texel(area, [RED], 2, 5).raw).toEqual([...RED, 255]);
    expect(texel(area, [RED], 7, 5).raw).toEqual([...RED, 255]);
    expect(texel(area, [RED], 12, 5).raw).toEqual([0, 0, 0, 0]);
    const clear = image(8, 8, () => RED);
    clear.rgba[3] = PARTS_KEY.alphaMin;
    expect([...premultiplyParts(clear.rgba, 8, 8, [RED]).slice(0, 4)]).toEqual([0, 0, 0, 0]);
  });

  it('an edge texel half the area and half white, mixed in sRGB, is half covered: the area colour × ½ in linear light', () => {
    // #d22d40 mixed 50 % with white in sRGB (a canvas, a JPEG): (233, 150, 160). Un-mixed in linear light it would be
    // about 0.69 of red.
    const edge = texel(areaEdge(RED, [233, 150, 160]), [RED], 8, 5);
    expect(edge.a).toBeCloseTo(0.5, 1);
    expect(near(edge.raw.slice(0, 3), RED.map((c) => toSrgb(linear(c) * 0.5)) as unknown as Rgb, 1)).toBe(true);
    // A pale area colour alike: #aed8e6 half with white is (215, 236, 243).
    const pale = texel(areaEdge([174, 216, 230], [215, 236, 243]), [[174, 216, 230]], 8, 5);
    expect(pale.a).toBeCloseTo(0.5, 1);
    expect(near(pale.rgb, [174, 216, 230])).toBe(true);
  });

  it.each([
    ['yellow #e0a000', YELLOW, [255, 231, 122]],
    ['red #d01010', [208, 16, 16], [219, 169, 158]],
    ['blue #1030d0', [16, 48, 208], [170, 182, 238]],
  ] as const)(
    'QA #455: a pale fringe texel beside %s is part of the area colour over the main texture, not a pale line',
    (_name, colour, fringe) => {
      // The white key alone gave it coverage 1 and its own pale colour.
      expect(partsCoverage(fringe[0], fringe[1], fringe[2])).toBe(1);
      const edge = texel(areaEdge(colour, fringe), [colour], 8, 5);
      expect(edge.a).toBeGreaterThan(0.2);
      expect(edge.a).toBeLessThan(0.8);
      expect(near(edge.rgb, colour)).toBe(true);
    },
  );

  it('QA #455: a JPEG speck in the white – (255, 255, 207) alone or a few together – is empty', () => {
    const speck: Rgb = [255, 255, 207];
    expect(partsCoverage(...speck)).toBe(1);
    // (A yellow area far away, as in QA's texture.)
    const area = (x: number, y: number) => x < 4 && y < 4;
    const alone = image(16, 16, (x, y) => (area(x, y) ? YELLOW : x === 8 && y === 8 ? speck : WHITE));
    expect(texel(alone, [YELLOW], 8, 8).a).toBe(0);
    const few = image(16, 16, (x, y) => (area(x, y) ? YELLOW : x >= 8 && x < 10 && y >= 8 && y < 10 ? speck : WHITE));
    expect(texel(few, [YELLOW], 8, 8).a).toBe(0);
    // With a pale colour in the CSV too (nearer white): still empty, and so is faint yellow ringing (15 %).
    const palette: Rgb[] = [YELLOW, [174, 216, 230]];
    expect(texel(alone, palette, 8, 8).a).toBe(0);
    const ringing = image(16, 16, (x, y) => (area(x, y) ? YELLOW : x === 8 && y === 8 ? [250, 241, 217] : WHITE));
    expect(texel(ringing, palette, 8, 8).a).toBe(0);
  });

  it('JPEG noise inside a saturated area, off the area colour but along its line within noise: the area colour', () => {
    // 0.93 of red, 0.2 off its line: further than `full` from red itself.
    const noisy: Rgb = [163, 66, 83];
    const img = image(16, 16, (x, y) => (x === 8 && y === 8 ? noisy : RED));
    expect(texel(img, [RED], 8, 8).raw).toEqual([...RED, 255]);
  });

  it('the nearest colour of the palette wins: each area its own colour, also a pale one beside a saturated one', () => {
    const palette: Rgb[] = [RED, BLUE, [174, 216, 230], YELLOW];
    const img = image(32, 8, (x) => palette[x >> 3]!);
    for (let k = 0; k < 4; k++) expect(texel(img, palette, k * 8 + 3, 4).raw).toEqual([...palette[k]!, 255]);
  });

  it('two areas meeting: a red|blue texel is part red, part blue and covers fully – never a third colour of the palette', () => {
    // Half red, half blue (sRGB), with purple and magenta in the palette too (the femur CSV has both).
    const mid: Rgb = [128, 78, 137];
    const palette: Rgb[] = [RED, BLUE, [117, 0, 255], [214, 0, 255]];
    const img = image(16, 16, (x) => (x < 8 ? RED : x === 8 ? mid : BLUE));
    const got = texel(img, palette, 8, 5);
    expect(got.a).toBe(1);
    // Half red and half blue in linear light, which is what the GPU makes of half a texel each.
    const want = [0, 1, 2].map((k) => toSrgb((linear(RED[k]!) + linear(BLUE[k]!)) / 2)) as unknown as Rgb;
    expect(near(got.rgb, want, 6)).toBe(true);
  });

  it('a colour of no area: a dark stroke stays as it is, a light grey is the empty surface; a grey is not made a mix of red', () => {
    const img = image(32, 4, (x) =>
      x < 20 ? RED : x < 24 ? [20, 20, 20] : x < 28 ? [128, 128, 128] : [200, 200, 200],
    );
    expect(texel(img, [RED], 21, 1).raw).toEqual([20, 20, 20, 255]);
    expect(texel(img, [RED], 25, 1).a).toBe(0);
    expect(texel(img, [RED], 29, 1).a).toBe(0);
  });

  it('an edge that looks like another, paler colour of the CSV is the area it borders, not that colour at full', () => {
    // #bce300 mixed with white is close to the pale #e7e592 of the same CSV (the femur's caput femoris).
    const green: Rgb = [188, 227, 0];
    const pale: Rgb = [231, 229, 146];
    const edge: Rgb = [230, 239, 158];
    const beside = image(16, 16, (x) => (x < 8 ? green : x === 8 ? edge : WHITE));
    const got = texel(beside, [green, pale], 8, 5);
    expect(got.a).toBeLessThan(0.8);
    expect(near(got.rgb, green)).toBe(true);
    // Beside the pale area, the same texel is the pale area.
    const own = image(16, 16, (x) => (x < 8 ? pale : x === 8 ? edge : WHITE));
    expect(texel(own, [green, pale], 8, 5).raw).toEqual([...pale, 255]);
  });

  it('a thin stripe of one area colour beside an area of a similar colour it is not lighter than keeps its colour', () => {
    const area = parseColour('#8e9fe7')!;
    const similar: Rgb = [120, 150, 225];
    const img = image(16, 16, (x) => (x < 8 ? area : x < 10 ? similar : WHITE));
    expect(texel(img, [area, similar], 8, 5).raw).toEqual([...similar, 255]);
    expect(texel(img, [area, similar], 9, 5).raw).toEqual([...similar, 255]);
  });

  it('the JPEG edge of a green area that matches a pale green of the CSV (#87ffc2, off its line) is part of the green', () => {
    const green = parseColour('#2da84a')!;
    const mint = parseColour('#87ffc2')!;
    const img = image(16, 16, (x) => (x < 8 ? green : x === 8 ? mint : WHITE));
    const got = texel(img, [green, mint], 8, 5);
    expect(got.a).toBeGreaterThan(0.25);
    expect(got.a).toBeLessThan(0.75);
    expect(near(got.rgb, green)).toBe(true);
  });

  it('a pale area beside the white is no edge of a darker colour of the CSV for one dark texel, nor a faint dark mix', () => {
    const pale = parseColour('#aed8e6')!;
    const dark = parseColour('#3d5cae')!;
    const fade = (v: number) => Math.round(0.7 * v + 0.3 * 255);
    const mixed: Rgb = [fade(dark[0]), fade(dark[1]), fade(dark[2])];
    // White, two pale texels, then one dark texel (a JPEG-darkened texel) or two faintly dark ones, then the pale area.
    const one = image(16, 16, (x) => (x < 6 ? WHITE : x === 8 ? dark : pale));
    const faint = image(16, 16, (x) => (x < 6 ? WHITE : x === 8 || x === 9 ? mixed : pale));
    for (const img of [one, faint]) expect(texel(img, [pale, dark], 7, 5).raw).toEqual([...pale, 255]);
  });

  it('a palette colour near white has no line from white: its area is the empty surface; none left = no-palette', () => {
    const img = image(16, 4, (x) => (x < 8 ? RED : [245, 245, 245]));
    expect(texel(img, [RED, [245, 245, 245]], 12, 1).a).toBe(0);
    expect(() => premultiplyParts(img.rgba, 16, 4, [[245, 245, 245]])).toThrow(PartsCoverError);
    expect(() => premultiplyParts(img.rgba, 16, 4, [])).toThrow('no-palette');
  });

  it('a CSV that does not describe the texture (most of its areas no mix of its colours) is a palette-mismatch', () => {
    const img = image(16, 16, (x) => (x < 12 ? [45, 168, 74] : WHITE));
    expect(() => premultiplyParts(img.rgba, 16, 16, [RED, BLUE])).toThrow('palette-mismatch');
    expect(() => premultiplyParts(img.rgba, 16, 16, [RED, [45, 168, 74]])).not.toThrow();
  });

  it('at the boundary: half of the areas explained by the CSV is enough, one texel fewer is a palette-mismatch', () => {
    // Red areas (in the CSV) and dark grey ones (a colour of no area), 10 inked texels in a row, no white.
    const GREY: Rgb = [60, 60, 60];
    const row = (red: number) => image(10, 1, (x) => (x < red ? RED : GREY));
    expect(() => premultiplyParts(row(5).rgba, 10, 1, [RED])).not.toThrow();
    expect(() => premultiplyParts(row(4).rgba, 10, 1, [RED])).toThrow('palette-mismatch');
  });

  it('the worker handler parses the palette, premultiplies sent bytes and says when it has no canvas or no palette', () => {
    expect(parseColour('#2D6FD2')).toEqual([45, 111, 210]);
    expect(parseColour(' #2d6fd2 ')).toEqual([45, 111, 210]);
    expect(parseColour('2d6fd2')).toBeNull();
    const sent = image(8, 8, (x) => (x === 0 ? WHITE : BLUE));
    const answer = handlePartsCoverMessage({
      kind: 'parts-cover',
      width: 8,
      height: 8,
      palette: ['#2d6fd2', 'nonsense'],
      data: sent.rgba.buffer,
    });
    expect('data' in answer && [...new Uint8Array(answer.data).slice(0, 4 * 8)]).toEqual([
      ...[0, 0, 0, 0],
      ...Array.from({ length: 7 }, () => [...BLUE, 255]).flat(),
    ]);
    const bitmap = { close() {} } as unknown as ImageBitmap;
    expect(handlePartsCoverMessage({ kind: 'parts-cover', width: 2, height: 1, palette: ['#2d6fd2'], bitmap })).toEqual(
      { kind: 'parts-cover', error: 'no-canvas' },
    );
    expect(handlePartsCoverMessage({ kind: 'parts-cover', width: 2, height: 1, palette: ['#ffffff'], bitmap })).toEqual(
      { kind: 'parts-cover', error: 'no-palette' },
    );
  });
});

// Areas painted with smooth edges (4 × 4 samples a texel, mixed in sRGB as a canvas does), saved as a JPEG of quality
// 60 and decoded – the fringe, ringing and block noise of a real areas texture – then keyed with their CSV colours.
const SIZE = 128;
type Shape = { colour: Rgb; inside: (x: number, y: number) => boolean };
const disc = (colour: Rgb, cx: number, cy: number, r: number): Shape => ({
  colour,
  inside: (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r,
});
/** A horizontal band of `colour` from row `top` to row `bottom` (an edge straight along the JPEG's blocks). */
const band = (colour: Rgb, top: number, bottom: number): Shape => ({
  colour,
  inside: (_x, y) => y >= top && y <= bottom,
});
function jpegAreas(shapes: Shape[], palette: readonly Rgb[]) {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  /** Per texel, how much of each shape it has (0–1). */
  const share = shapes.map(() => new Float32Array(SIZE * SIZE));
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++) {
          const k = shapes.findIndex((s) => s.inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4));
          const colour = k < 0 ? WHITE : shapes[k]!.colour;
          if (k >= 0) share[k]![y * SIZE + x]! += 1 / 16;
          for (let c = 0; c < 3; c++) sum[c]! += colour[c]! / 16;
        }
      rgba.set([...sum.map(Math.round), 255], (y * SIZE + x) * 4);
    }
  const encoded = jpeg.encode({ data: rgba, width: SIZE, height: SIZE }, 60);
  const decoded = jpeg.decode(encoded.data, { useTArray: true }).data;
  const out = premultiplyParts(decoded, SIZE, SIZE, palette);
  const covered = (i: number) => share.reduce((sum, s) => sum + s[i]!, 0);
  /** Texels whose shapes cover them fully, and every texel within `inset` of them too. */
  const inside = (i: number, inset: number) => {
    const x = i % SIZE;
    const y = (i - x) / SIZE;
    for (let v = y - inset; v <= y + inset; v++)
      for (let u = x - inset; u <= x + inset; u++) if (covered(v * SIZE + u) < 1) return false;
    return true;
  };
  /** No shape within `gap` texels. */
  const away = (i: number, gap: number) => {
    const x = i % SIZE;
    const y = (i - x) / SIZE;
    for (let v = Math.max(0, y - gap); v <= Math.min(SIZE - 1, y + gap); v++)
      for (let u = Math.max(0, x - gap); u <= Math.min(SIZE - 1, x + gap); u++)
        if (covered(v * SIZE + u) > 0) return false;
    return true;
  };
  return { out, share, covered, inside, away };
}

describe('premultiplyParts on a JPEG of quality 60', () => {
  const PALE = ['#8e9fe7', '#87ffc2', '#aed8e6', '#e7e592', '#95ffe9', '#91fe81', '#cd8be2', '#e8a757'];
  it.each(PALE)('pale CSV colour %s: alpha 1 all inside, the edge un-mixed, no speck away from it', (hex) => {
    const colour = parseColour(hex)!;
    const { out, covered, inside, away } = jpegAreas([disc(colour, 64, 64, 44)], [colour]);
    let interior = 0;
    let see = 0;
    let edges = 0;
    let error = 0;
    let specks = 0;
    for (let i = 0; i < SIZE * SIZE; i++) {
      const a = out[i * 4 + 3]! / 255;
      if (inside(i, 2)) {
        interior++;
        if (a < 0.9) see++;
      } else if (covered(i) > 0 && covered(i) < 1) {
        edges++;
        error += Math.abs(a - covered(i));
      } else if (away(i, 2) && a > 0.25) specks++;
    }
    expect(interior).toBeGreaterThan(5000);
    // The old keying left 600–1400 such texels in blotches along the inside of the edge (review r4).
    expect(see).toBe(0);
    expect(error / edges).toBeLessThan(0.2);
    expect(specks).toBe(0);
  });

  it.each([
    ['red', [210, 45, 64]],
    ['yellow', [224, 160, 0]],
    ['blue', [16, 48, 208]],
  ] as const)('saturated %s: alpha 1 all inside, the edge un-mixed, no speck away from it', (_name, colour) => {
    const { out, covered, inside, away } = jpegAreas([disc(colour, 64, 64, 44)], [colour]);
    let edges = 0;
    let error = 0;
    for (let i = 0; i < SIZE * SIZE; i++) {
      const a = out[i * 4 + 3]! / 255;
      if (inside(i, 2)) expect(a).toBeGreaterThanOrEqual(0.9);
      else if (covered(i) > 0 && covered(i) < 1) {
        edges++;
        error += Math.abs(a - covered(i));
      } else if (away(i, 2)) expect(a).toBeLessThanOrEqual(0.25);
    }
    expect(error / edges).toBeLessThan(0.15);
  });

  it('the edge of a blue area (pale blue #8e9fe7 in the CSV too, a blue mixed with white): blue, never pale blue', () => {
    const blue: Rgb = [45, 111, 210];
    const pale = parseColour('#8e9fe7')!;
    for (const shapes of [[disc(blue, 64, 64, 44)], [band(blue, 40, 88)]]) {
      const { out, covered } = jpegAreas(shapes, [blue, pale]);
      let edges = 0;
      for (let i = 0; i < SIZE * SIZE; i++) {
        const a = out[i * 4 + 3]! / 255;
        if (covered(i) === 0 || a < 0.1) continue;
        edges++;
        const got = [0, 1, 2].map((k) => toSrgb(linear(out[i * 4 + k]!) / a));
        expect(near(got, pale, 40), `${i % SIZE},${Math.floor(i / SIZE)} ${got.map(Math.round)}`).toBe(false);
      }
      expect(edges).toBeGreaterThan(1000);
    }
  });

  it('a pale blue area with a darker blue of its line in the CSV (#3d5cae): JPEG-darkened edge texels do not eat into it', () => {
    const pale = parseColour('#8e9fe7')!;
    const { out, inside } = jpegAreas([disc(pale, 63.5, 63.5, 58)], [pale, parseColour('#3d5cae')!]);
    for (let i = 0; i < SIZE * SIZE; i++)
      if (inside(i, 1)) expect(out[i * 4 + 3], `${i % SIZE},${Math.floor(i / SIZE)}`).toBeGreaterThanOrEqual(230);
  });

  it('a pale blue area beside a blue one: each keeps its colour, the pale one covers fully up to the seam', () => {
    const blue: Rgb = [45, 111, 210];
    const pale = parseColour('#8e9fe7')!;
    const { out, share, inside } = jpegAreas([disc(pale, 44, 64, 36), disc(blue, 84, 64, 36)], [blue, pale]);
    let paleInside = 0;
    for (let i = 0; i < SIZE * SIZE; i++) {
      if (!inside(i, 1) || share[0]![i]! < 1) continue;
      paleInside++;
      const a = out[i * 4 + 3]! / 255;
      expect(a, `${i % SIZE},${Math.floor(i / SIZE)}`).toBeGreaterThanOrEqual(0.9);
      const got = [0, 1, 2].map((k) => toSrgb(linear(out[i * 4 + k]!) / a));
      expect(near(got, pale, 40), `${i % SIZE},${Math.floor(i / SIZE)} ${got.map(Math.round)}`).toBe(true);
    }
    expect(paleInside).toBeGreaterThan(2000);
  });

  it('red and blue meeting (purple and magenta in the CSV too): the seam covers fully, in red and blue, never purple', () => {
    const red: Rgb = [210, 45, 64];
    const blue: Rgb = [45, 111, 210];
    const purple: Rgb = [117, 0, 255];
    const magenta: Rgb = [214, 0, 255];
    const { out, share, inside } = jpegAreas(
      [disc(red, 44, 64, 36), disc(blue, 84, 64, 36)],
      [red, blue, purple, magenta],
    );
    /** How far (sRGB, worst channel) a colour is from every mix of red and blue in linear light. */
    const offRedBlue = (c: number[]) => {
      let best = Infinity;
      for (let s = 0; s <= 1; s += 0.01)
        best = Math.min(
          best,
          Math.max(...c.map((v, k) => Math.abs(v - toSrgb(s * linear(red[k]!) + (1 - s) * linear(blue[k]!))))),
        );
      return best;
    };
    let seam = 0;
    let off = 0;
    for (let i = 0; i < SIZE * SIZE; i++) {
      // Texels of both discs, fully covered: the seam where they meet.
      if (!inside(i, 1) || share[0]![i]! === 0 || share[1]![i]! === 0) continue;
      seam++;
      const a = out[i * 4 + 3]! / 255;
      expect(a).toBeGreaterThanOrEqual(0.8);
      const got = [0, 1, 2].map((k) => toSrgb(linear(out[i * 4 + k]!) / a));
      expect(near(got, purple, 30) || near(got, magenta, 30)).toBe(false);
      if (offRedBlue(got) > 40) off++;
    }
    expect(seam).toBeGreaterThan(20);
    expect(off).toBeLessThanOrEqual(2);
  });
});
