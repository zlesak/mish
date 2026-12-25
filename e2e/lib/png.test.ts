import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { makePng, samePicture } from './png';

/** An RGB picture of 40×30 whose pixel at (x, y) is `value(x, y)` grey, written with one PNG filter on every row. */
function grey(value: (x: number, y: number) => number, filter = 0): Buffer {
  const [width, height] = [40, 30];
  const at = (x: number, y: number) => (x < 0 || y < 0 ? 0 : value(x, y));
  const raw: number[] = [];
  for (let y = 0; y < height; y++) {
    raw.push(filter);
    for (let x = 0; x < width; x++) {
      const [left, up, corner] = [at(x - 1, y), at(x, y - 1), at(x - 1, y - 1)];
      const guess = left + up - corner;
      const [a, b, c] = [left, up, corner].map((v) => Math.abs(guess - v)) as [number, number, number];
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      const byte = (at(x, y) - [0, left, up, (left + up) >> 1, paeth][filter]!) & 0xff;
      raw.push(byte, byte, byte);
    }
  }
  // The header of makePng, the data of this one.
  const png = makePng(width, height);
  const data = deflateSync(Buffer.from(raw));
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write('IDAT', 4);
  data.copy(chunk, 8);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(png.length - 12)]);
}

/** A dark disc on a light ground, its left edge at `left`. */
const disc = (left: number) => (x: number, y: number) => ((x - left - 8) ** 2 + (y - 15) ** 2 < 64 ? 60 : 220);
const still = disc(10);
/** `still` with `count` pixels in the corner `levels` off. */
const noisy = (count: number, levels: number) => (x: number, y: number) =>
  still(x, y) + (y === 0 && x < count ? levels : 0);

describe('samePicture (#808)', () => {
  it('allows for the noise of one pixel in a corner', () => {
    expect(samePicture(grey(still), grey(noisy(1, 3)))).toBe(true);
    expect(samePicture(grey(still), grey(noisy(4, -4)))).toBe(true);
    expect(samePicture(grey(still), grey(noisy(32, 1)))).toBe(true);
  });

  it('notices a moved scene, a faint change over many pixels and a clear one in a few', () => {
    expect(samePicture(grey(still), grey(disc(11)))).toBe(false);
    expect(samePicture(grey(still), grey(noisy(33, 1)))).toBe(false);
    expect(samePicture(grey(still), grey(noisy(5, 2)))).toBe(false);
    expect(samePicture(grey(still), grey(noisy(1, 12)))).toBe(false);
    expect(samePicture(grey(still), makePng(40, 31))).toBe(false);
  });

  it.each([1, 2, 3, 4])('reads rows written with filter %i', (filter) => {
    expect(samePicture(grey(still), grey(still, filter))).toBe(true);
    expect(samePicture(grey(still, filter), grey(disc(11)))).toBe(false);
  });
});
