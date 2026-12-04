import { describe, expect, it } from 'vitest';
import {
  CALLOUT_LIMIT,
  MIN_FACING,
  facesCamera,
  layoutCallouts,
  pickCallouts,
  type LayoutItem,
  type PlacedCallout,
} from './calloutLayout';

// #286: the pure parts of the area callouts – which areas get one (limit 12, the selected area first, then the largest),
// whether an area faces the camera, and where the labels go (two columns, no overlap, inside the canvas).

const candidate = (key: string, surface: number) => ({ key, surface });

describe('MOD-025 pickCallouts: at most 12, the selected area first, then the largest', () => {
  it('keeps everything up to the limit, largest first', () => {
    const picked = pickCallouts([candidate('a', 1), candidate('b', 3), candidate('c', 2)], null);
    expect(picked).toEqual(['b', 'c', 'a']);
  });

  it('never more than 12, even with dozens of areas (the brain)', () => {
    const many = Array.from({ length: 40 }, (_v, i) => candidate(`a${i}`, i + 1));
    const picked = pickCallouts(many, null);
    expect(CALLOUT_LIMIT).toBe(12);
    expect(picked).toHaveLength(12);
    expect(picked[0]).toBe('a39');
    expect(picked[11]).toBe('a28');
  });

  it('the selected area is always in, even when it is the smallest, and comes first', () => {
    const many = Array.from({ length: 40 }, (_v, i) => candidate(`a${i}`, i + 1));
    const picked = pickCallouts(many, 'a0');
    expect(picked).toHaveLength(12);
    expect(picked[0]).toBe('a0');
    expect(picked).not.toContain('a28');
    expect(picked).toContain('a29');
  });

  it('a selected area that is not among the candidates (hidden, turned away) takes no slot', () => {
    const many = Array.from({ length: 20 }, (_v, i) => candidate(`a${i}`, i + 1));
    const picked = pickCallouts(many, 'gone');
    expect(picked).toHaveLength(12);
    expect(picked).not.toContain('gone');
  });

  it('ties keep the order of the candidates (stable), a custom limit is honoured', () => {
    expect(pickCallouts([candidate('x', 1), candidate('y', 1), candidate('z', 1)], null, 2)).toEqual(['x', 'y']);
    expect(pickCallouts([], 'a')).toEqual([]);
  });
});

describe('MOD-025 facesCamera: an area turned away from the camera is hidden', () => {
  it('looking at the normal, and from the side up to the limit, shows it', () => {
    expect(facesCamera([0, 0, 1], [0, 0, 5])).toBe(true);
    expect(facesCamera([0, 0, 1], [3, 0, 4])).toBe(true);
  });

  it('near the horizon (normal · direction < 0.1) and from behind hides it', () => {
    expect(MIN_FACING).toBe(0.1);
    expect(facesCamera([0, 0, 1], [10, 0, 0.5])).toBe(false);
    expect(facesCamera([0, 0, 1], [0, 0, -5])).toBe(false);
    expect(facesCamera([1, 0, 0], [0.05, 1, 0])).toBe(false);
    expect(facesCamera([1, 0, 0], [0.2, 1, 0])).toBe(true);
  });

  it('the direction need not be a unit vector, a zero direction hides', () => {
    expect(facesCamera([0, 1, 0], [0, 100, 0])).toBe(true);
    expect(facesCamera([0, 1, 0], [0, 0, 0])).toBe(false);
  });
});

const canvas = { width: 400, height: 300 };
const item = (key: string, x: number, y: number, width = 80, height = 24): LayoutItem => ({ key, x, y, width, height });

const overlap = (a: PlacedCallout, b: PlacedCallout) =>
  a.box.x < b.box.x + b.box.width &&
  b.box.x < a.box.x + a.box.width &&
  a.box.y < b.box.y + b.box.height &&
  b.box.y < a.box.y + a.box.height;

function expectValid(placed: readonly PlacedCallout[], size = canvas) {
  for (const p of placed) {
    expect(p.box.x, `${p.key} left`).toBeGreaterThanOrEqual(0);
    expect(p.box.y, `${p.key} top`).toBeGreaterThanOrEqual(0);
    expect(p.box.x + p.box.width, `${p.key} right`).toBeLessThanOrEqual(size.width);
    expect(p.box.y + p.box.height, `${p.key} bottom`).toBeLessThanOrEqual(size.height);
  }
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      expect(overlap(placed[i]!, placed[j]!), `${placed[i]!.key} × ${placed[j]!.key}`).toBe(false);
    }
}

describe('#286 layoutCallouts: two columns, no overlap, inside the canvas', () => {
  it('a label sits beside its anchor on the side of the canvas centre the anchor is on', () => {
    const [left, right] = layoutCallouts([item('l', 100, 150), item('r', 300, 150)], canvas);
    expect(left!.side).toBe('left');
    expect(right!.side).toBe('right');
    expect(left!.box.x).toBeLessThan(canvas.width / 2);
    expect(right!.box.x).toBeGreaterThan(canvas.width / 2);
    // Centred on the anchor's height when there is room.
    expect(left!.box.y + left!.box.height / 2).toBeCloseTo(150);
    expect(left!.anchor).toEqual({ x: 100, y: 150 });
  });

  it('the line ends at the edge of the label facing the model', () => {
    const [left, right] = layoutCallouts([item('l', 100, 150), item('r', 300, 150)], canvas);
    expect(left!.end).toEqual({ x: left!.box.x + left!.box.width, y: left!.box.y + left!.box.height / 2 });
    expect(right!.end).toEqual({ x: right!.box.x, y: right!.box.y + right!.box.height / 2 });
  });

  it('labels on one side with the same height are pushed apart and keep a gap', () => {
    const items = ['a', 'b', 'c', 'd'].map((k, i) => item(k, 50 + i * 10, 150));
    const placed = layoutCallouts(items, canvas);
    expect(placed).toHaveLength(4);
    expectValid(placed);
    const ys = placed.map((p) => p.box.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThan(24);
  });

  it('within a column the order follows the anchors from the top', () => {
    const placed = layoutCallouts([item('low', 60, 200), item('high', 60, 50), item('mid', 60, 120)], canvas);
    const byY = [...placed].sort((a, b) => a.box.y - b.box.y).map((p) => p.key);
    expect(byY).toEqual(['high', 'mid', 'low']);
  });

  it('a label never leaves the canvas: anchors at the top and bottom edge are pulled in', () => {
    const placed = layoutCallouts([item('top', 40, 0), item('bottom', 360, 300), item('out', 200, -50)], canvas);
    expectValid(placed);
  });

  it('a crowd at the bottom edge is moved up, not out', () => {
    const items = Array.from({ length: 6 }, (_v, i) => item(`k${i}`, 40 + i, 295));
    const placed = layoutCallouts(items, canvas);
    expect(placed).toHaveLength(6);
    expectValid(placed);
  });

  it('twelve labels all fit a normal canvas without overlap', () => {
    const items = Array.from({ length: 12 }, (_v, i) => item(`k${i}`, 60 + ((i * 97) % 280), 20 + ((i * 53) % 260)));
    const placed = layoutCallouts(items, canvas);
    expect(placed).toHaveLength(12);
    expectValid(placed);
  });

  it('when a column cannot hold them all (a small canvas), the lowest priority is dropped, never an overlap', () => {
    const small = { width: 320, height: 100 };
    const items = Array.from({ length: 8 }, (_v, i) => item(`p${i}`, 30, 10 + i * 10));
    const placed = layoutCallouts(items, small);
    expect(placed.length).toBeLessThan(8);
    expect(placed.length).toBeGreaterThan(0);
    expectValid(placed, small);
    // The input is in priority order: the first ones survive.
    expect(placed.map((p) => p.key)).toEqual(items.slice(0, placed.length).map((i) => i.key));
  });

  it('returns the placed labels in the input (priority) order', () => {
    const items = [item('b', 300, 50), item('a', 60, 200), item('c', 320, 220)];
    expect(layoutCallouts(items, canvas).map((p) => p.key)).toEqual(['b', 'a', 'c']);
  });

  it('a label wider than the canvas is narrowed to fit; no items, no labels', () => {
    const [wide] = layoutCallouts([item('w', 50, 50, 900)], canvas);
    expect(wide!.box.width).toBeLessThanOrEqual(canvas.width);
    expectValid([wide!]);
    expect(layoutCallouts([], canvas)).toEqual([]);
  });

  it('two wide labels with anchors either side of the centre never overlap across the columns (320 x 320, 200 px each)', () => {
    const square = { width: 320, height: 320 };
    const placed = layoutCallouts([item('l', 150, 100, 200), item('r', 170, 100, 200)], square);
    expect(placed).toHaveLength(2);
    expect(overlap(placed[0]!, placed[1]!)).toBe(false);
    expectValid(placed, square);
    // Each is cut to its half of the canvas less the gap: (320 - 2 * 8 - 6) / 2 = 149.
    for (const p of placed) expect(p.box.width).toBeLessThanOrEqual(149);
    expect(placed[0]!.box.x + placed[0]!.box.width).toBeLessThan(placed[1]!.box.x);
  });

  it('is pure: the same input gives the same output and the input is not changed', () => {
    const items = [item('a', 60, 200), item('b', 300, 50)];
    const copy = JSON.stringify(items);
    expect(layoutCallouts(items, canvas)).toEqual(layoutCallouts(items, canvas));
    expect(JSON.stringify(items)).toBe(copy);
  });
});
