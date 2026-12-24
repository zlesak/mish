import { describe, expect, it } from 'vitest';
import { buildAreaIndex } from '../../src/scene/areaIndex';

describe('#453 area-index image', () => {
  it('numbers every mask pixel by its area (index + 1, 0 for none) with the tolerance and alpha threshold of the highlight', () => {
    // Four pixels, rows from the top: red, near-blue, transparent red, white.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 4, 3, 250, 255, 255, 0, 0, 10, 255, 255, 255, 255]);
    const index = buildAreaIndex({ data, width: 2, height: 2 }, [
      { key: 'red', color: { r: 255, g: 0, b: 0 } },
      { key: 'blue', color: { r: 0, g: 0, b: 255 } },
    ]);
    expect(index).toMatchObject({ width: 2, height: 2, channels: 1, keys: ['red', 'blue'] });
    expect([...index.data]).toEqual([1, 2, 0, 0]);
  });

  it('255 areas and more take two bytes per pixel (little-endian)', () => {
    // Only the last of 300 areas is blue.
    const areas = Array.from({ length: 300 }, (_v, i) => ({
      key: `a${i}`,
      color: { r: 0, g: 0, b: i === 299 ? 200 : 0 },
    }));
    const index = buildAreaIndex({ data: new Uint8ClampedArray([0, 0, 200, 255]), width: 1, height: 1 }, areas);
    expect(index.channels).toBe(2);
    expect([...index.data]).toEqual([300 & 255, 300 >> 8]);
  });
});
