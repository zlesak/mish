import { describe, expect, it } from 'vitest';
import {
  CALLOUT_LIMIT,
  CALLOUT_REACH,
  MIN_FACING,
  facesCamera,
  layoutCallouts,
  pickCallouts,
  type LayoutItem,
  type PlacedCallout,
} from '../../src/scene/calloutLayout';

// #286, #302: the pure parts of the area callouts – which areas get one (limit 12, the selected area first, then the
// largest), whether an area faces the camera, and where the chips go (right next to the point, above or below it, no
// overlap, inside the canvas).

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
const REACH = 24;
const options = { reach: REACH, gap: 6, margin: 8 };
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

describe('#302 layoutCallouts: a chip right next to its point, above or below, no overlap, inside the canvas', () => {
  it('a lone chip goes above its point (like the landing page), on the side with room, at the line’s end', () => {
    const [left, right] = layoutCallouts([item('l', 100, 150), item('r', 300, 150)], canvas, options);
    expect(left).toMatchObject({ lift: 'up', side: 'right', anchor: { x: 100, y: 150 } });
    expect(right).toMatchObject({ lift: 'up', side: 'left', anchor: { x: 300, y: 150 } });
    // The chip starts at the point and extends away from the canvas edge; its lower edge is `reach` above the point.
    expect(left!.box).toEqual({ x: 100, y: 150 - REACH - 24, width: 80, height: 24 });
    expect(right!.box).toEqual({ x: 300 - 80, y: 150 - REACH - 24, width: 80, height: 24 });
    expect(left!.shift).toBe(0);
    expect(left!.line).toBe(REACH);
  });

  it('a point near the top edge puts the chip below it; the line is vertical from the point to the chip', () => {
    const [near] = layoutCallouts([item('t', 100, 20)], canvas, options);
    expect(near).toMatchObject({ lift: 'down', anchor: { x: 100, y: 20 } });
    expect(near!.box.y).toBe(20 + REACH);
    expect(near!.end).toEqual({ x: 100, y: 20 + REACH });
    const [up] = layoutCallouts([item('u', 100, 150)], canvas, options);
    expect(up!.end).toEqual({ x: 100, y: 150 - REACH });
  });

  it('a point near a side edge keeps the chip inside the canvas by a shift inwards; the line stays at the point and meets the chip', () => {
    // Anchor 30 from the left: a chip of 80 on its left side would start at −50, so it is shifted to the margin.
    const [shifted] = layoutCallouts([item('s', 30, 150, 80)], canvas, {
      ...options,
      previous: new Map([['s', { lift: 'up', side: 'left' }]]),
    });
    expect(shifted).toMatchObject({ side: 'left', anchor: { x: 30, y: 150 } });
    expect(shifted!.box.x).toBe(options.margin);
    expect(shifted!.shift).toBe(options.margin - (30 - 80));
    // A point closer to the edge than the margin: the chip comes as close as the point, so its line still meets it.
    const [edge] = layoutCallouts([item('e', 397, 150, 80)], canvas, options);
    expect(edge!.box.x + edge!.box.width).toBeLessThanOrEqual(canvas.width);
    expect(edge!.anchor.x).toBeGreaterThanOrEqual(edge!.box.x);
    expect(edge!.anchor.x).toBeLessThanOrEqual(edge!.box.x + edge!.box.width);
    const [first] = layoutCallouts([item('f', 2, 150, 80)], canvas, options);
    expect(first!.box.x).toBeGreaterThanOrEqual(0);
    expect(first!.anchor.x).toBeGreaterThanOrEqual(first!.box.x);
    for (const p of [shifted!, edge!, first!]) expectValid([p]);
  });

  it('a chip is never over the point it labels: the line always reaches it at its own x', () => {
    const items = [item('a', 5, 150), item('b', 395, 150), item('c', 200, 5), item('d', 200, 295)];
    for (const p of layoutCallouts(items, canvas, options)) {
      expect(p.anchor.x, p.key).toBeGreaterThanOrEqual(p.box.x);
      expect(p.anchor.x, p.key).toBeLessThanOrEqual(p.box.x + p.box.width);
    }
  });

  it('two points close together get chips that do not overlap: one flips below, or goes to the other side', () => {
    const placed = layoutCallouts([item('a', 150, 150), item('b', 160, 150)], canvas, options);
    expect(placed).toHaveLength(2);
    expectValid(placed);
    expect(placed[0]).toMatchObject({ lift: 'up', side: 'right' });
    expect(placed[1]!.lift === 'down' || placed[1]!.side === 'left').toBe(true);
  });

  it('a chip does not cover another callout’s point nor its line', () => {
    const items = [item('a', 100, 150), item('b', 140, 150 - REACH - 12)];
    const placed = layoutCallouts(items, canvas, options);
    expect(placed).toHaveLength(2);
    const [a, b] = placed;
    const covers = (p: PlacedCallout, x: number, y: number) =>
      x >= p.box.x && x <= p.box.x + p.box.width && y >= p.box.y && y <= p.box.y + p.box.height;
    expect(covers(a!, b!.anchor.x, b!.anchor.y)).toBe(false);
    expect(covers(b!, a!.anchor.x, a!.anchor.y)).toBe(false);
  });

  it('a crowd at one point is stacked (longer lines) or spread, never overlapping, higher priority keeps its place', () => {
    const items = ['a', 'b', 'c', 'd'].map((k, i) => item(k, 200 + i * 6, 150));
    const placed = layoutCallouts(items, canvas, options);
    expect(placed.length).toBeGreaterThanOrEqual(2);
    expectValid(placed);
    expect(placed[0]).toMatchObject({ key: 'a', lift: 'up', line: REACH });
  });

  it('a label never leaves the canvas: anchors at the edges and outside it', () => {
    const placed = layoutCallouts(
      [item('top', 40, 0), item('bottom', 360, 300), item('out', 200, -50), item('far', 900, 150)],
      canvas,
      options,
    );
    expectValid(placed);
  });

  it('twelve chips on a normal canvas: those that fit never overlap, and most are shown', () => {
    const items = Array.from({ length: 12 }, (_v, i) => item(`k${i}`, 60 + ((i * 97) % 280), 40 + ((i * 53) % 220)));
    const placed = layoutCallouts(items, canvas, options);
    expect(placed.length).toBeGreaterThanOrEqual(8);
    expectValid(placed);
  });

  it('when they cannot all fit (a tiny canvas) the lowest priority is dropped, never an overlap', () => {
    const small = { width: 200, height: 140 };
    const items = Array.from({ length: 8 }, (_v, i) => item(`p${i}`, 100 + i, 70));
    const placed = layoutCallouts(items, small, options);
    expect(placed.length).toBeLessThan(8);
    expect(placed.length).toBeGreaterThan(0);
    expectValid(placed, small);
    // Priority order: a dropped one is never above a shown one.
    const kept = new Set(placed.map((p) => p.key));
    const firstDropped = items.findIndex((i) => !kept.has(i.key));
    expect(items.slice(0, firstDropped).every((i) => kept.has(i.key))).toBe(true);
    expect(kept.has('p0')).toBe(true);
  });

  it('a lone chip is shown even when it needs the whole canvas height: too tall for any side, it is dropped, not cut', () => {
    expect(layoutCallouts([item('x', 50, 50, 80, 400)], canvas, options)).toEqual([]);
  });

  it('returns the placed chips in the input (priority) order', () => {
    const items = [item('b', 300, 150), item('a', 60, 200), item('c', 320, 40)];
    expect(layoutCallouts(items, canvas, options).map((p) => p.key)).toEqual(['b', 'a', 'c']);
  });

  it('a chip wider than the canvas is narrowed to fit (the layer cuts the text with an ellipsis); no items, no chips', () => {
    const [wide] = layoutCallouts([item('w', 50, 150, 900)], canvas, options);
    expect(wide!.box.width).toBe(canvas.width - 2 * options.margin);
    expectValid([wide!]);
    expect(layoutCallouts([], canvas, options)).toEqual([]);
  });

  it('is pure: the same input gives the same output and the input is not changed', () => {
    const items = [item('a', 60, 200), item('b', 300, 50), item('c', 70, 205)];
    const copy = JSON.stringify(items);
    expect(layoutCallouts(items, canvas, options)).toEqual(layoutCallouts(items, canvas, options));
    expect(JSON.stringify(items)).toBe(copy);
  });

  it('defaults: without options the same rules hold (a tiny canvas returns nothing rather than a chip outside it)', () => {
    expect(layoutCallouts([item('a', 5, 5, 80, 24)], { width: 20, height: 20 })).toEqual([]);
    const [one] = layoutCallouts([item('a', 100, 150)], canvas);
    expect(one!.line).toBe(CALLOUT_REACH);
  });
});

/** Deterministic pseudo-random numbers (an LCG), so the sets below are the same on every run. */
const lcg = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

describe('#302 layoutCallouts: lines never run through a chip or along another line', () => {
  const covers = (p: PlacedCallout, x: number, y1: number, y2: number) =>
    x >= p.box.x &&
    x <= p.box.x + p.box.width &&
    Math.max(y1, y2) >= p.box.y &&
    Math.min(y1, y2) <= p.box.y + p.box.height;

  it('a chip placed later does not have its line through a chip placed earlier (it stacks above it instead)', () => {
    // A takes the chip above (200,100); B (250,100) cannot go below (the canvas is low there), so it may not take
    // a longer line up through A's chip either.
    const low = { width: 400, height: 150 };
    const placed = layoutCallouts([item('a', 200, 100), item('b', 250, 100)], low, options);
    for (const p of placed)
      for (const q of placed) if (p !== q) expect(covers(q, p.anchor.x, p.anchor.y, p.end.y)).toBe(false);
  });

  it('no line through any other chip, whatever the crowd (300 random sets, a small canvas)', () => {
    const random = lcg(7);
    for (let n = 0; n < 300; n++) {
      const items = Array.from({ length: 8 }, (_v, i) =>
        item(`k${i}`, 20 + Math.floor(random() * 360), 20 + Math.floor(random() * 160), 40 + Math.floor(random() * 60)),
      );
      const placed = layoutCallouts(items, { width: 400, height: 200 }, options);
      for (const p of placed)
        for (const q of placed)
          if (p !== q) expect(covers(q, p.anchor.x, p.anchor.y, p.end.y), `${n} ${p.key}/${q.key}`).toBe(false);
    }
  });

  it('two points at the same x never get lines on top of each other', () => {
    const lines = (placed: PlacedCallout[]) =>
      placed.map((p) => [p.anchor.x, Math.min(p.anchor.y, p.end.y), Math.max(p.anchor.y, p.end.y)] as const);
    const together = (a: readonly number[], b: readonly number[]) =>
      Math.abs(a[0]! - b[0]!) <= options.gap && a[2]! >= b[1]! && a[1]! <= b[2]!;
    // Same x, close in y: the second cannot reuse the first's line.
    const placed = layoutCallouts([item('a', 200, 150), item('b', 200, 120), item('c', 203, 180)], canvas, options);
    const l = lines(placed);
    expect(placed.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < l.length; i++)
      for (let j = i + 1; j < l.length; j++) expect(together(l[i]!, l[j]!)).toBe(false);
    const random = lcg(11);
    for (let n = 0; n < 300; n++) {
      const items = Array.from({ length: 6 }, (_v, i) =>
        item(`k${i}`, 100 + Math.floor(random() * 3) * 2, 30 + Math.floor(random() * 140), 50),
      );
      const ls = lines(layoutCallouts(items, { width: 300, height: 200 }, options));
      for (let i = 0; i < ls.length; i++)
        for (let j = i + 1; j < ls.length; j++) expect(together(ls[i]!, ls[j]!), `${n}`).toBe(false);
    }
  });
});

describe('#302 layoutCallouts: chips do not jump while the model turns (MOD-025)', () => {
  const side = (placed: PlacedCallout[], key: string) => placed.find((p) => p.key === key)?.side;

  it('a point moving across the canvas centre in 1 px steps keeps its side while that side is free', () => {
    let previous = new Map<string, PlacedCallout>();
    const sides: string[] = [];
    for (let x = 150; x <= 250; x++) {
      const placed = layoutCallouts([item('a', x, 150)], canvas, { ...options, previous });
      previous = new Map(placed.map((p) => [p.key, p]));
      sides.push(side(placed, 'a')!);
    }
    expect(new Set(sides)).toEqual(new Set(['right']));
    // Without memory the side flips at the centre (what the hysteresis prevents).
    expect(side(layoutCallouts([item('a', 199, 150)], canvas, options), 'a')).toBe('right');
    expect(side(layoutCallouts([item('a', 201, 150)], canvas, options), 'a')).toBe('left');
  });

  it('a rotation sweep (points drifting along arcs, the selection fixed) changes side or lift only a few times', () => {
    const keys = ['a', 'b', 'c', 'd', 'e'];
    const run = (remember: boolean) => {
      let previous = new Map<string, PlacedCallout>();
      let last = new Map<string, PlacedCallout>();
      let changes = 0;
      for (let step = 0; step <= 120; step++) {
        const turn = (step / 120) * Math.PI * 0.6;
        const items = keys.map((k, i) =>
          item(k, 200 + 150 * Math.sin(turn + i * 0.9 - 1.2), 60 + i * 38 + 20 * Math.cos(turn + i)),
        );
        const placed = layoutCallouts(items, canvas, { ...options, previous: remember ? previous : undefined });
        for (const p of placed) {
          const was = last.get(p.key);
          if (was && (was.side !== p.side || was.lift !== p.lift)) changes++;
        }
        previous = new Map(placed.map((p) => [p.key, p]));
        last = previous;
      }
      return changes;
    };
    const withMemory = run(true);
    expect(withMemory).toBeLessThanOrEqual(8);
    expect(withMemory).toBeLessThan(run(false));
  });

  it('a remembered side that is no longer free is given up (no overlap just to stay put)', () => {
    const previous = new Map([['b', { lift: 'up' as const, side: 'right' as const }]]);
    const placed = layoutCallouts([item('a', 150, 150), item('b', 160, 150)], canvas, { ...options, previous });
    expectValid(placed);
    expect(placed).toHaveLength(2);
  });
});

describe('#302 layoutCallouts: float rounding never drops a chip that fits', () => {
  it('a lone chip near the right edge whose width is a long fraction is placed (DEVCR round 2)', () => {
    const placed = layoutCallouts(
      [item('a', 892.4161448070855, 300, 139.7667621494116)],
      { width: 900, height: 560 },
      options,
    );
    expect(placed).toHaveLength(1);
    expectValid(placed, { width: 900, height: 560 });
  });

  it('every lone chip with its point within the margin of either side edge is placed (fractional points and widths)', () => {
    const random = lcg(11);
    const size = { width: 900, height: 560 };
    for (let n = 0; n < 4000; n++) {
      const edge = random() < 0.5 ? random() * options.margin : size.width - random() * options.margin;
      const placed = layoutCallouts([item('a', edge, 100 + random() * 360, 40 + random() * 200)], size, options);
      expect(placed, `x=${edge}`).toHaveLength(1);
    }
  });

  it('the selected (first) item is never dropped in a 14-item fuzz that leaves it room', () => {
    const random = lcg(5);
    const size = { width: 900, height: 560 };
    for (let n = 0; n < 300; n++) {
      const items = Array.from({ length: 14 }, (_v, i) =>
        item(`k${i}`, random() * 900, 40 + random() * 480, 40 + random() * 140),
      );
      const placed = layoutCallouts(items, size, options);
      expect(placed[0]?.key, `set ${n}`).toBe('k0');
    }
  });
});

describe('#451 layoutCallouts: chips keep clear of the rail, the view cube and the camera panel (MOD-025)', () => {
  // The stage's chrome over the canvas, in canvas pixels: the camera panel bottom right, the view cube top right.
  const pad = { x: 288, y: 196, width: 104, height: 96 };
  const cube = { x: 300, y: 8, width: 92, height: 92 };
  const rail = { x: 8, y: 8, width: 120, height: 60 };
  const obstacles = [pad, cube, rail];
  const meets = (p: PlacedCallout, box: typeof pad) =>
    p.box.x < box.x + box.width &&
    box.x < p.box.x + p.box.width &&
    p.box.y < box.y + box.height &&
    box.y < p.box.y + p.box.height;
  const lineMeets = (p: PlacedCallout, box: typeof pad) =>
    p.anchor.x >= box.x &&
    p.anchor.x <= box.x + box.width &&
    Math.max(p.anchor.y, p.end.y) >= box.y &&
    Math.min(p.anchor.y, p.end.y) <= box.y + box.height;

  it('a chip that would lie under the camera panel goes to the other side of its point', () => {
    const previous = new Map([['a', { lift: 'up' as const, side: 'right' as const }]]);
    const [under] = layoutCallouts([item('a', 250, 230)], canvas, { ...options, previous });
    expect(meets(under!, pad)).toBe(true);
    const [clear] = layoutCallouts([item('a', 250, 230)], canvas, { ...options, previous, obstacles });
    expect(clear).toMatchObject({ side: 'left', lift: 'up' });
    expect(meets(clear!, pad)).toBe(false);
  });

  it('a chip (and its line) that would reach into the view cube goes below its point instead', () => {
    const [under] = layoutCallouts([item('c', 340, 120)], canvas, options);
    expect(under!.lift).toBe('up');
    expect(meets(under!, cube) || lineMeets(under!, cube)).toBe(true);
    const [clear] = layoutCallouts([item('c', 340, 120)], canvas, { ...options, obstacles });
    expect(clear!.lift).toBe('down');
    expect(meets(clear!, cube)).toBe(false);
    expect(lineMeets(clear!, cube)).toBe(false);
  });

  it('its line does not run through the chrome either, even when the chip itself would be clear of it', () => {
    // A small box between the point and the chip above it: the chip clears it (gap included), its line does not.
    const tool = { x: 196, y: 142, width: 8, height: 6 };
    const [plain] = layoutCallouts([item('t', 200, 160)], canvas, options);
    expect(plain!.lift).toBe('up');
    expect(meets(plain!, tool)).toBe(false);
    expect(lineMeets(plain!, tool)).toBe(true);
    const [clear] = layoutCallouts([item('t', 200, 160)], canvas, { ...options, obstacles: [tool] });
    expect(clear!.lift).toBe('down');
    expect(lineMeets(clear!, tool)).toBe(false);
  });

  it('keeps the gap to the chrome too, as between two chips', () => {
    // Up-left of (290, 250) ends 2 px before the panel: closer than the gap, so the chip goes elsewhere.
    const close = { x: 292, y: 200, width: 100, height: 92 };
    const previous = new Map([['g', { lift: 'up' as const, side: 'left' as const }]]);
    const [g] = layoutCallouts([item('g', 290, 250)], canvas, { ...options, previous, obstacles: [close] });
    expect(g!.box.x + g!.box.width + options.gap <= close.x || g!.box.y + g!.box.height + options.gap <= close.y).toBe(
      true,
    );
  });

  it('where no place is clear of the chrome the chip is still shown, where it would be without it (only a preference)', () => {
    const everywhere = [{ x: 0, y: 0, width: canvas.width, height: canvas.height }];
    const items = [item('a', 100, 150), item('b', 300, 150), item('c', 200, 40)];
    expect(layoutCallouts(items, canvas, { ...options, obstacles: everywhere })).toEqual(
      layoutCallouts(items, canvas, options),
    );
  });

  it('no obstacles (none given, an empty list, boxes of no size) changes nothing', () => {
    const random = lcg(3);
    for (let n = 0; n < 100; n++) {
      const items = Array.from({ length: 8 }, (_v, i) =>
        item(`k${i}`, Math.floor(random() * 400), Math.floor(random() * 300), 40 + Math.floor(random() * 60)),
      );
      const plain = layoutCallouts(items, canvas, options);
      expect(layoutCallouts(items, canvas, { ...options, obstacles: [] })).toEqual(plain);
      expect(
        layoutCallouts(items, canvas, { ...options, obstacles: [{ x: 300, y: 200, width: 0, height: 0 }] }),
      ).toEqual(plain);
    }
  });

  it('with the chrome in place the chips still never overlap and stay inside the canvas; more of them keep clear of it', () => {
    const random = lcg(19);
    const clearOf = (placed: PlacedCallout[]) => placed.filter((p) => !obstacles.some((o) => meets(p, o))).length;
    let withChrome = 0;
    let without = 0;
    for (let n = 0; n < 300; n++) {
      const items = Array.from({ length: 8 }, (_v, i) =>
        item(`k${i}`, 20 + Math.floor(random() * 360), 20 + Math.floor(random() * 260), 40 + Math.floor(random() * 60)),
      );
      const placed = layoutCallouts(items, canvas, { ...options, obstacles });
      expectValid(placed);
      withChrome += clearOf(placed);
      without += clearOf(layoutCallouts(items, canvas, options));
    }
    expect(withChrome).toBeGreaterThan(without * 1.05);
  });

  it('a lone chip that has a place clear of the chrome (box with the gap, and line) always takes one', () => {
    const random = lcg(23);
    const clear = (p: PlacedCallout) =>
      !obstacles.some(
        (o) =>
          lineMeets(p, o) ||
          meets(p, {
            x: o.x - options.gap,
            y: o.y - options.gap,
            width: o.width + 2 * options.gap,
            height: o.height + 2 * options.gap,
          }),
      );
    for (let n = 0; n < 500; n++) {
      const one = item('a', Math.floor(random() * 400), Math.floor(random() * 300), 40 + Math.floor(random() * 60));
      const sides = ['left', 'right'] as const;
      const lifts = ['up', 'down'] as const;
      // Any of the four first-level places of the chip without the chrome that happens to be clear of it.
      const someClear = sides.some((side) =>
        lifts.some((lift) =>
          layoutCallouts([one], canvas, { ...options, previous: new Map([['a', { side, lift }]]) }).some(clear),
        ),
      );
      const [placed] = layoutCallouts([one], canvas, { ...options, obstacles });
      if (someClear) expect(placed && clear(placed), `${one.x},${one.y}`).toBe(true);
    }
  });

  it('keeping clear of a later point comes before keeping clear of the chrome (the later label is not pushed out)', () => {
    // A low canvas: a chip of (150, 80) fits only above it. Left of the point it would cover the point of b, right of it
    // it lies under the chrome. It goes under the chrome, and b keeps its label below its point.
    const low = { width: 300, height: 120 };
    const box = { x: 160, y: 20, width: 60, height: 40 };
    const placed = layoutCallouts([item('a', 150, 80), item('b', 100, 45)], low, { ...options, obstacles: [box] });
    expect(placed.map((p) => p.key)).toEqual(['a', 'b']);
    expect(placed[0]).toMatchObject({ lift: 'up', side: 'right' });
    expect(placed[1]).toMatchObject({ lift: 'down' });
    expectValid(placed, low);
  });

  it('the chrome never costs a label: every label placed without it is placed with it (2000 crowded scenes)', () => {
    // A chip moved off the chrome may take the place a later label needed; then the chrome gives way, not the label.
    const random = lcg(29);
    const wide = { width: 600, height: 450 };
    const chrome = [
      { x: 440, y: 330, width: 150, height: 110 },
      { x: 520, y: 8, width: 72, height: 72 },
      { x: 8, y: 8, width: 200, height: 40 },
    ];
    let avoided = 0;
    for (let n = 0; n < 2000; n++) {
      const items = Array.from({ length: 12 }, (_v, i) =>
        item(`k${i}`, 20 + random() * 560, 20 + random() * 410, 50 + random() * 80, 26),
      );
      const plain = layoutCallouts(items, wide, options);
      const placed = layoutCallouts(items, wide, { ...options, obstacles: chrome });
      const kept = new Set(placed.map((p) => p.key));
      expect(
        plain.filter((p) => !kept.has(p.key)).map((p) => p.key),
        `scene ${n}`,
      ).toEqual([]);
      expectValid(placed, wide);
      if (JSON.stringify(placed) !== JSON.stringify(plain)) avoided++;
    }
    // …and the chrome still changes the layout in most scenes (it is not simply ignored).
    expect(avoided).toBeGreaterThan(1000);
    // Pure computing, 13 s on a CI machine and more on a busy one.
  }, 60_000);

  it('the selected (first) item still keeps its place first: the chrome does not push it out for a later one', () => {
    const placed = layoutCallouts([item('sel', 250, 230), item('other', 170, 230)], canvas, { ...options, obstacles });
    expect(placed[0]?.key).toBe('sel');
    expect(meets(placed[0]!, pad)).toBe(false);
  });
});
