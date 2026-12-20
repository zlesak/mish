import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '@mish/model-files';
import {
  areaOfCells,
  bandLabel,
  bandRank,
  cellOpacity,
  cellPosition,
  cellRect,
  MAX_TABLE_CELLS,
  tableCells,
} from '../../src/detail/heatmapLayer';

// PV-9 (#326, R90): the pure part of the heatmap layer – where a cell sits on the picture (the viewer reads a pick at
// row (1 − v)·height, so v = 0 is the bottom), how strong it is, and which area of the mask it mostly covers.

const cell = (x: number, y: number, learners: '5-9' | '10-19' | '20-49' | '50+' = '5-9') => ({
  x,
  y,
  learners,
  areaId: null,
});

/** A picture of `size` px whose left half is `left`, right half `right` (opaque), as decoded pixels. */
function halves(size: number, left: [number, number, number], right: [number, number, number]): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      const [r, g, b] = col < size / 2 ? left : right;
      data.set([r, g, b, 255], (row * size + col) * 4);
    }
  return { width: size, height: size, data };
}

describe('cellRect / cellPosition', () => {
  it('v grows upwards: grid row y is drawn at 31 − y from the top; the position counts from the left and the top', () => {
    expect(cellRect(cell(0, 0))).toEqual({ x: 0, y: 31 });
    expect(cellRect(cell(31, 31))).toEqual({ x: 31, y: 0 });
    expect(cellRect(cell(9, 22))).toEqual({ x: 9, y: 9 });
    expect(cellPosition(cell(0, 0))).toEqual({ column: 1, row: 32 });
    expect(cellPosition(cell(31, 31))).toEqual({ column: 32, row: 1 });
  });
});

describe('bands (round 3: the server sends only bands)', () => {
  it('rank orders the bands; the label is the range with an en dash', () => {
    expect(['5-9', '10-19', '20-49', '50+'].map((b) => bandRank(b as never))).toEqual([0, 1, 2, 3]);
    expect(['5-9', '10-19', '20-49', '50+'].map((b) => bandLabel(b as never))).toEqual([
      '5–9',
      '10–19',
      '20–49',
      '50+',
    ]);
  });
});

describe('cellOpacity (by band rank)', () => {
  it('the busiest cell is the strongest, the threshold cell the weakest, never invisible', () => {
    expect(cellOpacity(10, 5, 10)).toBeCloseTo(0.9);
    expect(cellOpacity(5, 5, 10)).toBeCloseTo(0.35);
    expect(cellOpacity(5, 5, 5)).toBeCloseTo(0.9);
  });
});

describe('tableCells', () => {
  it('the first MAX_TABLE_CELLS cells as the server sorted them (busiest first)', () => {
    const cells = Array.from({ length: 30 }, (_, i) => cell(i, 0, i < 10 ? '50+' : '5-9'));
    expect(MAX_TABLE_CELLS).toBe(20);
    expect(tableCells(cells)).toEqual(cells.slice(0, 20));
  });
});

describe('areaOfCells (the mask decides the cell’s area in the browser)', () => {
  const areas = [
    { areaId: 'a-red', color: '#ff0000', name: 'Červená' },
    { areaId: 'a-green', color: '#00ff00', name: 'Zelená' },
  ];

  it('a cell over the red half is the red area, over the green half the green one', () => {
    const image = halves(64, [255, 0, 0], [0, 255, 0]);
    const result = areaOfCells(image, [cell(3, 10), cell(28, 10)], areas);
    expect(result.get('3,10')).toBe('a-red');
    expect(result.get('28,10')).toBe('a-green');
  });

  it('JPG drift within the tolerance still matches; a colour of no area is null (outside the areas)', () => {
    const image = halves(64, [250, 6, 3], [255, 255, 255]);
    const result = areaOfCells(image, [cell(3, 10), cell(28, 10)], areas);
    expect(result.get('3,10')).toBe('a-red');
    expect(result.get('28,10')).toBeNull();
  });

  it('the area with most pixels in the cell wins (a cell on the edge)', () => {
    // 64 px: a cell is 2 px wide; cell x = 15 covers columns 30–31 (left half), x = 16 columns 32–33 (right half).
    const image = halves(64, [255, 0, 0], [0, 255, 0]);
    expect(areaOfCells(image, [cell(15, 0)], areas).get('15,0')).toBe('a-red');
    expect(areaOfCells(image, [cell(16, 0)], areas).get('16,0')).toBe('a-green');
  });

  it('the majority decides, not the first area hit (DEVCR-PV-9 N1)', () => {
    // 320 px: a cell is 10 px wide, every column sampled. In cell x = 0 the first 3 columns are red, the other 7 green:
    // red is met first on every sampled row, green has most pixels.
    const size = 320;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let row = 0; row < size; row++)
      for (let col = 0; col < size; col++)
        data.set(col < 3 ? [255, 0, 0, 255] : [0, 255, 0, 255], (row * size + col) * 4);
    expect(areaOfCells({ width: size, height: size, data }, [cell(0, 7)], areas).get('0,7')).toBe('a-green');
  });

  it('transparent pixels belong to no area', () => {
    const image = halves(64, [255, 0, 0], [0, 255, 0]);
    const data = image.data as Uint8ClampedArray;
    for (let i = 3; i < data.length; i += 4) data[i] = 0;
    expect(areaOfCells(image, [cell(3, 10)], areas).get('3,10')).toBeNull();
  });

  it('v = 0 is the bottom of the picture: a top-red / bottom-green mask gives green for row 0', () => {
    const size = 64;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let row = 0; row < size; row++)
      for (let col = 0; col < size; col++)
        data.set(row < size / 2 ? [255, 0, 0, 255] : [0, 255, 0, 255], (row * size + col) * 4);
    const result = areaOfCells({ width: size, height: size, data }, [cell(5, 0), cell(5, 31)], areas);
    expect(result.get('5,0')).toBe('a-green');
    expect(result.get('5,31')).toBe('a-red');
  });
});
