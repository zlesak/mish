import { describe, expect, it } from 'vitest';
import { applyMask, colorMatch, handleMaskMessage } from '../../src/scene/textureMask';

// New: the old textureMaskWorker.js had no tests.
const px = (...values: number[]) => Uint8ClampedArray.from(values).buffer;

/** A `size`² RGBA image of one colour, with a `[from, to)` square painted `inside`. */
function square(size: number, background: number[], inside: number[], from: number, to: number) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const colour = x >= from && x < to && y >= from && y < to ? inside : background;
      data.set(colour, (y * size + x) * 4);
    }
  }
  return data;
}
const pixel = (data: Uint8ClampedArray, size: number, x: number, y: number) =>
  Array.from(data.slice((y * size + x) * 4, (y * size + x) * 4 + 4));

describe('M3-6: the correct area is outlined without colour (#40)', () => {
  const size = 64;
  const gray = [120, 120, 120, 255];
  const green = [0, 255, 0, 255];
  const base = () => square(size, gray, gray, 0, 0).buffer;
  const mask = () => square(size, [0, 0, 0, 255], green, 16, 48).buffer;
  const correct = () => ({ maskData: mask(), colorRgb: { r: 0, g: 255, b: 0 } });

  it('draws a black and white border and a hatch inside, and leaves everything outside untouched', () => {
    const out = applyMask({
      mainData: base(),
      maskData: mask(),
      maskColorRgb: null,
      width: size,
      height: size,
      correct: correct(),
    });

    expect(pixel(out, size, 2, 2)).toEqual(gray); // outside
    expect(pixel(out, size, 60, 30)).toEqual(gray);
    const border = new Set<string>();
    for (let x = 16; x < 48; x++) border.add(pixel(out, size, x, 16).slice(0, 3).join());
    expect(border).toEqual(new Set(['0,0,0', '255,255,255'])); // dashed: both tones along the border
    const inner = new Set<string>();
    for (let x = 24; x < 40; x++) inner.add(pixel(out, size, x, 32).join());
    expect(inner).toEqual(new Set([gray.join(), [72, 72, 72, 255].join()])); // hatched, not recoloured
  });

  it('keeps the selected area highlight underneath and only that colour is blended', () => {
    const red = { r: 255, g: 0, b: 0 };
    const redMask = square(size, [0, 0, 0, 255], [255, 0, 0, 255], 4, 10).buffer;
    const out = applyMask({
      mainData: base(),
      maskData: redMask,
      maskColorRgb: red,
      width: size,
      height: size,
      opacity: 1,
      correct: correct(),
    });
    expect(pixel(out, size, 6, 6)).toEqual([255, 0, 0, 255]);
    expect(pixel(out, size, 40, 40).slice(0, 3)).not.toEqual([255, 0, 0]);
  });

  it('without a selected area and without a correct one the texture is returned as it was', () => {
    const out = applyMask({ mainData: base(), maskData: mask(), maskColorRgb: null, width: size, height: size });
    expect(Array.from(out)).toEqual(Array.from(new Uint8ClampedArray(base())));
  });

  it('a correct colour that no mask pixel has changes nothing', () => {
    const out = applyMask({
      mainData: base(),
      maskData: mask(),
      maskColorRgb: null,
      width: size,
      height: size,
      correct: { maskData: mask(), colorRgb: { r: 0, g: 0, b: 255 } },
    });
    expect(Array.from(out)).toEqual(Array.from(new Uint8ClampedArray(base())));
  });
});

describe('texture mask worker', () => {
  it('blends the area colour over pixels whose mask matches and keeps the rest', () => {
    const out = applyMask({
      mainData: px(100, 100, 100, 255, 10, 20, 30, 128),
      maskData: px(255, 0, 0, 255, 0, 255, 0, 255),
      maskColorRgb: { r: 255, g: 0, b: 0 },
      width: 2,
      height: 1,
      opacity: 0.5,
    });

    expect(Array.from(out)).toEqual([178, 50, 50, 255, 10, 20, 30, 128]);
  });

  it('accepts noisy mask edges within the tolerance but not beyond it', () => {
    expect(colorMatch(250, 5, 3, 255, 0, 0)).toBe(true);
    expect(colorMatch(246, 0, 0, 255, 0, 0)).toBe(false);
  });

  it('ignores transparent mask pixels even when their colour matches', () => {
    const out = applyMask({
      mainData: px(1, 2, 3, 4),
      maskData: px(255, 0, 0, 10),
      maskColorRgb: { r: 255, g: 0, b: 0 },
      width: 1,
      height: 1,
    });
    expect(Array.from(out)).toEqual([1, 2, 3, 4]);
  });

  it('answers with the result buffer as a transferable, or with an error message', () => {
    const ok = handleMaskMessage({
      mainData: px(0, 0, 0, 255),
      maskData: px(0, 0, 255, 255),
      maskColorRgb: { r: 0, g: 0, b: 255 },
      width: 1,
      height: 1,
      opacity: 1,
    });
    expect('mainData' in ok.response && Array.from(new Uint8ClampedArray(ok.response.mainData))).toEqual([
      0, 0, 255, 255,
    ]);
    expect(ok.transfer).toHaveLength(1);

    const failed = handleMaskMessage({
      mainData: px(),
      maskData: px(),
      maskColorRgb: { r: 0, g: 0, b: 0 },
      width: -1,
      height: 1,
    });
    expect(failed.response).toEqual({ error: expect.any(String) });
  });
});

// #251: a quiz shows the question's own areas texture; the selection is drawn on that texture. Blending the area
// colour over pixels of that same colour would change nothing, so the selected area keeps its colour and every other
// pixel is dimmed – the selection reads at a glance, and the correct area's black-and-white outline stays distinct.
describe('#251 selection on the areas texture itself (style "dim-others")', () => {
  const size = 32;
  const red = [255, 0, 0, 255];
  const blue = [0, 0, 255, 255];
  const areas = () => square(size, blue, red, 8, 24);

  it('keeps the selected area as it is and dims everything else by the opacity', () => {
    const out = applyMask({
      mainData: areas().buffer,
      maskData: areas().buffer,
      maskColorRgb: { r: 255, g: 0, b: 0 },
      width: size,
      height: size,
      opacity: 0.5,
      style: 'dim-others',
    });
    expect(pixel(out, size, 12, 12)).toEqual(red);
    expect(pixel(out, size, 2, 2)).toEqual([0, 0, 128, 255]);
  });

  it('never dims to black: at full opacity other areas keep a fifth of their brightness', () => {
    const out = applyMask({
      mainData: areas().buffer,
      maskData: areas().buffer,
      maskColorRgb: { r: 255, g: 0, b: 0 },
      width: size,
      height: size,
      opacity: 1,
      style: 'dim-others',
    });
    expect(pixel(out, size, 2, 2)).toEqual([0, 0, 51, 255]);
  });

  it('with no selection (a result showing only the correct area) nothing is dimmed', () => {
    const out = applyMask({
      mainData: areas().buffer,
      maskData: areas().buffer,
      maskColorRgb: null,
      width: size,
      height: size,
      style: 'dim-others',
    });
    expect(pixel(out, size, 2, 2)).toEqual(blue);
  });

  it('the default style still blends the area colour over the main texture (models detail, chapters)', () => {
    const grey = square(size, [100, 100, 100, 255], [100, 100, 100, 255], 0, 0);
    const out = applyMask({
      mainData: grey.buffer,
      maskData: areas().buffer,
      maskColorRgb: { r: 255, g: 0, b: 0 },
      width: size,
      height: size,
      opacity: 0.5,
    });
    expect(pixel(out, size, 12, 12)).toEqual([178, 50, 50, 255]);
    expect(pixel(out, size, 2, 2)).toEqual([100, 100, 100, 255]);
  });
});
