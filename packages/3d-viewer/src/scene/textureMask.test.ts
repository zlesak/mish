import { describe, expect, it } from 'vitest';
import { applyMask, colorMatch, handleMaskMessage } from './textureMask';

// New: the old textureMaskWorker.js had no tests.
const px = (...values: number[]) => Uint8ClampedArray.from(values).buffer;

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
