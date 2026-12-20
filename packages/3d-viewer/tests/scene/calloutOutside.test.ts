import { describe, expect, it } from 'vitest';
import {
  distanceTo,
  layoutCallouts,
  linesMeet,
  type LayoutBox,
  type LayoutItem,
  type Outline,
  type PlacedCallout,
} from '../../src/scene/calloutLayout';
import { maskOutline } from '../../src/scene/calloutOutline';

// #454: labels outside the model's outline where they fit, joined to their dot by a straight slanted line; where none
// fits, the label stays next to its dot as before (#302, a vertical line). The outline is a synthetic mask here: a disk
// (the sphere of the test fixture as the area-ID pass sees it), drawn at half the canvas resolution like a large canvas.

const GAP = 6;
const MARGIN = 8;
const REACH = 32;
const options = { gap: GAP, margin: MARGIN, reach: REACH };

/** A disk of radius `r` (CSS px) at (`cx`, `cy`) on a canvas of `width` × `height`, in mask pixels of `scale` CSS px. */
function disk(width: number, height: number, cx: number, cy: number, r: number, scale = 2): Outline {
  const w = Math.ceil(width / scale);
  const h = Math.ceil(height / scale);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (Math.hypot((x + 0.5) * scale - cx, (y + 0.5) * scale - cy) <= r) mask[y * w + x] = 1;
  return maskOutline(mask, w, h, scale, scale);
}

/** Is any CSS pixel of the box covered by the disk (checked against the disk itself, not the outline's answer)? */
const boxTouchesDisk = (box: LayoutBox, cx: number, cy: number, r: number) => {
  const nx = Math.min(Math.max(cx, box.x), box.x + box.width);
  const ny = Math.min(Math.max(cy, box.y), box.y + box.height);
  return Math.hypot(nx - cx, ny - cy) < r;
};

const item = (key: string, x: number, y: number, width = 90, height = 26): LayoutItem => ({ key, x, y, width, height });

const overlap = (a: LayoutBox, b: LayoutBox) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const cross = (a: PlacedCallout, b: PlacedCallout) => {
  const o = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return (
    o(a.anchor, a.end, b.anchor) * o(a.anchor, a.end, b.end) < 0 &&
    o(b.anchor, b.end, a.anchor) * o(b.anchor, b.end, a.end) < 0
  );
};

const insideCanvas = (box: LayoutBox, width: number, height: number) =>
  box.x >= MARGIN - 1e-9 &&
  box.y >= MARGIN - 1e-9 &&
  box.x + box.width <= width - MARGIN + 1e-9 &&
  box.y + box.height <= height - MARGIN + 1e-9;

/** The leader ends on the chip's edge (the middle of the side that faces the dot). */
const endsOnChip = (p: PlacedCallout) => {
  const { box, end } = p;
  const onX = end.x >= box.x - 1e-9 && end.x <= box.x + box.width + 1e-9;
  const onY = end.y >= box.y - 1e-9 && end.y <= box.y + box.height + 1e-9;
  const onEdge =
    Math.abs(end.x - box.x) < 1e-9 ||
    Math.abs(end.x - box.x - box.width) < 1e-9 ||
    Math.abs(end.y - box.y) < 1e-9 ||
    Math.abs(end.y - box.y - box.height) < 1e-9;
  return onX && onY && onEdge;
};

describe('#454 maskOutline: the model’s screen outline from the coverage mask of the area-ID pass', () => {
  it('tells how far the model reaches across rows and columns (CSS px)', () => {
    const outline = disk(800, 600, 400, 300, 200);
    const [left, right] = outline.rows(290, 310)!;
    expect(left).toBeCloseTo(200, -1);
    expect(right).toBeCloseTo(600, -1);
    const [top, bottom] = outline.cols(390, 410)!;
    expect(top).toBeCloseTo(100, -1);
    expect(bottom).toBeCloseTo(500, -1);
    expect(outline.rows(0, 50)).toBeNull();
    expect(outline.cols(0, 150)).toBeNull();
  });

  it('rows and columns partly or wholly off the mask count only the part on it; nothing covered, nothing reported', () => {
    const outline = disk(100, 100, 50, 50, 20);
    expect(outline.rows(-50, -10)).toBeNull();
    expect(outline.rows(-50, 1000)).toEqual([30, 70]);
    expect(outline.cols(60, 400)![0]).toBeGreaterThan(30);
    // A concave shape: the extent across several rows is the widest of them.
    const mask = new Uint8Array(4 * 3);
    mask.set([1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0]);
    const c = maskOutline(mask, 4, 3, 10, 10);
    expect(c.rows(0, 30)).toEqual([0, 40]);
    expect(c.rows(10, 20)).toEqual([30, 40]);
    expect(c.cols(10, 20)).toEqual([20, 30]);
    const empty = maskOutline(new Uint8Array(4), 2, 2, 50, 50);
    expect(empty.rows(0, 100)).toBeNull();
    expect(empty.cols(0, 100)).toBeNull();
  });
});

describe('#454 layoutCallouts with an outline: labels outside the model where they fit', () => {
  const W = 1000;
  const H = 700;
  const outline = disk(W, H, 500, 350, 200);

  it('a dot right of the middle gets its label outside the model on the right, joined by a slanted line', () => {
    const [p] = layoutCallouts([item('a', 620, 330)], { width: W, height: H }, { ...options, outline });
    expect(p!.outside).toBe('right');
    expect(boxTouchesDisk(p!.box, 500, 350, 200 + GAP - 0.5)).toBe(false);
    expect(p!.box.x).toBeGreaterThan(700);
    expect(p!.anchor).toEqual({ x: 620, y: 330 });
    expect(endsOnChip(p!)).toBe(true);
    // The line is as long as the way from the dot to the chip's near edge.
    expect(p!.line).toBeCloseTo(Math.hypot(p!.end.x - 620, p!.end.y - 330));
  });

  it('prefers the side nearest the dot: left, right, above and below', () => {
    const sides = layoutCallouts(
      [item('l', 330, 360), item('r', 670, 340), item('u', 500, 180), item('d', 510, 520)],
      { width: W, height: H },
      { ...options, outline },
    );
    expect(Object.fromEntries(sides.map((p) => [p.key, p.outside]))).toEqual({
      l: 'left',
      r: 'right',
      u: 'up',
      d: 'down',
    });
  });

  it('falls back to today’s place next to the dot (vertical line) where nothing fits outside the model', () => {
    // The model fills the canvas but for a strip narrower than a label.
    const full = disk(400, 400, 200, 200, 400);
    const [p] = layoutCallouts([item('a', 200, 200)], { width: 400, height: 400 }, { ...options, outline: full });
    expect(p!.outside).toBeUndefined();
    expect(p!.end.x).toBe(200);
    expect(p!.line).toBe(REACH);
  });

  it('a label outside stays inside the canvas: a dot near the canvas edge takes the other side or falls back', () => {
    // The disk touches the right edge: there is no room on its right, the label goes elsewhere.
    const edge = disk(W, H, 830, 350, 160);
    const [p] = layoutCallouts([item('a', 940, 350)], { width: W, height: H }, { ...options, outline: edge });
    expect(insideCanvas(p!.box, W, H)).toBe(true);
    if (p!.outside) expect(boxTouchesDisk(p!.box, 830, 350, 160 + GAP - 0.5)).toBe(false);
    expect(p!.outside).not.toBe('right');
  });

  it('labels outside never overlap one another, and their leaders do not cross (dots ordered along one side)', () => {
    // Five dots down the right half of the sphere: their labels stack on the right in the same order.
    const items = [0, 1, 2, 3, 4].map((i) => item(`k${i}`, 600 + (i % 2) * 15, 260 + i * 40));
    // In priority order, not in the order of height: the middle one first.
    const order = [items[2]!, items[0]!, items[4]!, items[1]!, items[3]!];
    const placed = layoutCallouts(order, { width: W, height: H }, { ...options, outline });
    expect(placed).toHaveLength(5);
    expect(placed.every((p) => p.outside === 'right')).toBe(true);
    for (const a of placed)
      for (const b of placed) {
        if (a === b) continue;
        expect(overlap(a.box, b.box)).toBe(false);
        expect(cross(a, b)).toBe(false);
      }
    const byDot = [...placed].sort((a, b) => a.anchor.y - b.anchor.y).map((p) => p.key);
    const byChip = [...placed].sort((a, b) => a.box.y - b.box.y).map((p) => p.key);
    expect(byChip).toEqual(byDot);
  });

  it('keeps clear of the chrome: a label that would go under the camera panel goes elsewhere outside the model', () => {
    // The panel covers the whole room on the right of the model at the dot's height.
    const panel = { x: 700, y: 200, width: 300, height: 300 };
    const [p] = layoutCallouts(
      [item('a', 640, 350)],
      { width: W, height: H },
      { ...options, outline, obstacles: [panel] },
    );
    expect(p!.outside).toBeDefined();
    expect(
      overlap(p!.box, {
        x: panel.x - GAP,
        y: panel.y - GAP,
        width: panel.width + 2 * GAP,
        height: panel.height + 2 * GAP,
      }),
    ).toBe(false);
    expect(boxTouchesDisk(p!.box, 500, 350, 200 + GAP - 0.5)).toBe(false);
  });

  it('a label outside and a fallback label never overlap, and no leader runs through another label', () => {
    // One dot near the rim (room outside), many in the middle of a model that leaves room for few labels.
    const tight = disk(500, 400, 220, 200, 150);
    const items = [
      item('rim', 355, 200),
      ...Array.from({ length: 8 }, (_v, i) => item(`m${i}`, 180 + i * 20, 150 + (i % 3) * 40)),
    ];
    const placed = layoutCallouts(items, { width: 500, height: 400 }, { ...options, outline: tight });
    expect(placed.find((p) => p.key === 'rim')!.outside).toBe('right');
    for (const a of placed) {
      expect(insideCanvas(a.box, 500, 400)).toBe(true);
      for (const b of placed) {
        if (a === b) continue;
        expect(overlap(a.box, b.box)).toBe(false);
        expect(segmentHitsBox(a.anchor, a.end, b.box)).toBe(false);
        expect(cross(a, b)).toBe(false);
      }
    }
  });

  it('random scenes: outside labels are off the model, inside the canvas, out of the chrome; no overlap, no crossing', () => {
    let seed = 454;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 300; run++) {
      const width = 320 + Math.floor(random() * 1300);
      const height = 320 + Math.floor(random() * 700);
      const r = Math.min(width, height) * (0.2 + random() * 0.3);
      const cx = width / 2 + (random() - 0.5) * width * 0.2;
      const cy = height / 2 + (random() - 0.5) * height * 0.2;
      const shape = disk(width, height, cx, cy, r);
      const chrome = [
        { x: 0, y: 0, width: 56, height: Math.min(height, 260) },
        { x: width - 150, y: 0, width: 150, height: 150 },
        { x: width - 260, y: height - 90, width: 260, height: 90 },
      ];
      const items = Array.from({ length: 1 + Math.floor(random() * 12) }, (_v, i) => {
        const angle = random() * 2 * Math.PI;
        const d = random() * r * 0.95;
        return item(`k${i}`, cx + Math.cos(angle) * d, cy + Math.sin(angle) * d, 40 + random() * 120, 26);
      });
      const placed = layoutCallouts(items, { width, height }, { ...options, outline: shape, obstacles: chrome });
      for (const a of placed) {
        expect(insideCanvas(a.box, width, height)).toBe(true);
        if (a.outside) {
          expect(boxTouchesDisk(a.box, cx, cy, r + GAP - 2.5)).toBe(false);
          expect(chrome.some((o) => overlap(a.box, o))).toBe(false);
          expect(endsOnChip(a)).toBe(true);
        }
        for (const b of placed) {
          if (a === b) continue;
          expect(overlap(a.box, b.box)).toBe(false);
          if (a.outside || b.outside) {
            expect(cross(a, b)).toBe(false);
            expect(segmentHitsBox(a.anchor, a.end, b.box)).toBe(false);
          }
        }
      }
    }
  });
});

describe('#454 layoutCallouts: a stable layout while the camera moves, recomputed at rest', () => {
  const W = 1000;
  const H = 700;
  const outline = disk(W, H, 500, 350, 200);

  it('without an outline (the camera moves) a label outside follows its dot: the same offset from it, no new layout', () => {
    const [rest] = layoutCallouts([item('a', 620, 330)], { width: W, height: H }, { ...options, outline });
    const previous = new Map([['a', rest!]]);
    const [moved] = layoutCallouts([item('a', 612, 341)], { width: W, height: H }, { ...options, previous });
    expect(moved!.outside).toBe(rest!.outside);
    expect(moved!.box.x - moved!.anchor.x).toBeCloseTo(rest!.box.x - rest!.anchor.x);
    expect(moved!.box.y - moved!.anchor.y).toBeCloseTo(rest!.box.y - rest!.anchor.y);
    expect(endsOnChip(moved!)).toBe(true);
  });

  it('a following label that would leave the canvas or meet another label falls back next to its dot', () => {
    const [rest] = layoutCallouts([item('a', 620, 330)], { width: W, height: H }, { ...options, outline });
    const previous = new Map([['a', rest!]]);
    const [moved] = layoutCallouts([item('a', 900, 330)], { width: W, height: H }, { ...options, previous });
    expect(insideCanvas(moved!.box, W, H)).toBe(true);
    expect(moved!.outside).toBeUndefined();
  });

  it('at rest the side it had is kept while it still fits (no flipping from one side of the model to the other)', () => {
    // A dot almost in the middle: right and left are nearly as good; the remembered side wins.
    const [first] = layoutCallouts([item('a', 505, 350)], { width: W, height: H }, { ...options, outline });
    const other = first!.outside === 'right' ? 'left' : 'right';
    const remembered = { ...first!, outside: other } as PlacedCallout;
    const [again] = layoutCallouts(
      [item('a', 505, 350)],
      { width: W, height: H },
      { ...options, outline, previous: new Map([['a', remembered]]) },
    );
    expect(again!.outside).toBe(other);
  });

  it('without an outline and without a label outside before, the layout is today’s (#302)', () => {
    const items = [item('a', 300, 300), item('b', 320, 310)];
    const plain = layoutCallouts(items, { width: W, height: H }, options);
    expect(plain.every((p) => p.outside === undefined)).toBe(true);
    expect(plain.every((p) => p.end.x === p.anchor.x)).toBe(true);
  });
});

/** Does the segment from `a` to `b` pass through the box (its inside, not merely touching an edge)? */
function segmentHitsBox(a: { x: number; y: number }, b: { x: number; y: number }, box: LayoutBox): boolean {
  const steps = 200;
  for (let i = 0; i <= steps; i++) {
    const x = a.x + ((b.x - a.x) * i) / steps;
    const y = a.y + ((b.y - a.y) * i) / steps;
    if (x > box.x + 0.5 && x < box.x + box.width - 0.5 && y > box.y + 0.5 && y < box.y + box.height - 0.5) return true;
  }
  return false;
}

describe('#454 DEVCR r1: the near half, the weights and the lines’ distances', () => {
  const W = 1000;
  const H = 700;
  const outline = disk(W, H, 500, 350, 200);

  it('M1: the cap’s dot at the top of a phone’s model, “up” blocked by the rail: never out through the far side', () => {
    // 320 px phone: a 286 px square stage, the sphere about 64 px round its middle, the rail and the cube at the top.
    const phone = disk(286, 286, 143, 140, 66);
    const rail = [
      { x: 8, y: 8, width: 117, height: 42 },
      { x: 237, y: 8, width: 42, height: 42 },
    ];
    const cap = item('cap', 143, 92, 105, 22);
    const [p] = layoutCallouts([cap], { width: 286, height: 286 }, { ...options, outline: phone, obstacles: rail });
    expect(p!.outside).not.toBe('down');
    expect(p!.outside ?? 'fallback').toMatch(/^(up|fallback)$/);
    // Without the rail the cap goes up, the near side.
    const [free] = layoutCallouts([cap], { width: 286, height: 286 }, { ...options, outline: phone });
    expect(free!.outside).toBe('up');
  });

  it('M1: a side is open only for a dot in the model’s half facing it (15 % slack); random scenes keep to it', () => {
    let seed = 4541;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 300; run++) {
      const r = 80 + random() * 200;
      const shape = disk(W, H, 500, 350, r);
      const items = Array.from({ length: 1 + Math.floor(random() * 8) }, (_v, i) => {
        const angle = random() * 2 * Math.PI;
        const d = random() * r * 0.95;
        return item(`k${i}`, 500 + Math.cos(angle) * d, 350 + Math.sin(angle) * d, 40 + random() * 120, 26);
      });
      for (const p of layoutCallouts(items, { width: W, height: H }, { ...options, outline: shape })) {
        if (!p.outside) continue;
        const across = p.outside === 'left' || p.outside === 'right';
        const offset = across ? p.anchor.y - 350 : p.anchor.x - 500;
        const half = Math.sqrt(Math.max(0, r * r - offset * offset));
        const slack = 0.15 * 2 * half + 2;
        const at = across ? p.anchor.x - 500 : p.anchor.y - 350;
        if (p.outside === 'right' || p.outside === 'down') expect(at).toBeGreaterThanOrEqual(-slack);
        else expect(at).toBeLessThanOrEqual(slack);
      }
    }
  });

  it('beside the model wins a near tie with above it (×1.25)', () => {
    // A dot up and right of the middle: up is a little nearer than right, right still wins.
    const [p] = layoutCallouts([item('a', 586, 227, 60, 26)], { width: W, height: H }, { ...options, outline });
    expect(p!.outside).toBe('right');
  });

  it('a second dot level with the first goes a step along the side, not round to another side', () => {
    const placed = layoutCallouts(
      [item('a', 620, 350), item('b', 640, 352)],
      { width: W, height: H },
      { ...options, outline },
    );
    expect(placed.map((p) => p.outside)).toEqual(['right', 'right']);
    expect(placed[1]!.box.y).not.toBe(placed[0]!.box.y);
  });

  it('a slanted line keeps the gap from a dot still to come (its own line starts there)', () => {
    // b lies on the level line a would take to the right.
    const placed = layoutCallouts(
      [item('a', 560, 350), item('b', 650, 350)],
      { width: W, height: H },
      { ...options, outline },
    );
    const a = placed.find((p) => p.key === 'a')!;
    expect(a.outside).toBeDefined();
    expect(distanceTo({ x: 650, y: 350 }, a.anchor, a.end)).toBeGreaterThan(GAP);
    expect(placed).toHaveLength(2);
  });

  it('distanceTo measures to the segment, not to its line beyond the ends', () => {
    expect(distanceTo({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
    expect(distanceTo({ x: 20, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(10);
    expect(distanceTo({ x: -3, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
    expect(distanceTo({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBe(5);
  });

  it('linesMeet: crossing lines, and a line passing within the gap of the other’s dot or end', () => {
    const line = (anchor: { x: number; y: number }, end: { x: number; y: number }) =>
      ({ anchor, end }) as PlacedCallout;
    const a = line({ x: 0, y: 0 }, { x: 100, y: 0 });
    expect(linesMeet(a, line({ x: 50, y: -20 }, { x: 50, y: 20 }), GAP)).toBe(true);
    // Parallel and far apart: no.
    expect(linesMeet(a, line({ x: 0, y: 40 }, { x: 100, y: 40 }), GAP)).toBe(false);
    // The other's dot 4 px off this line; this line's dot 4 px off the other; the other's end 4 px off this line.
    expect(linesMeet(a, line({ x: 50, y: 4 }, { x: 50, y: 60 }), GAP)).toBe(true);
    expect(linesMeet(line({ x: 50, y: 4 }, { x: 50, y: 60 }), a, GAP)).toBe(true);
    expect(linesMeet(a, line({ x: 50, y: 60 }, { x: 50, y: 4 }), GAP)).toBe(true);
    expect(linesMeet(line({ x: 50, y: 60 }, { x: 50, y: 4 }), a, GAP)).toBe(true);
  });

  it('N2: at rest a second layout with the first as `previous` changes nothing (300 scenes with chrome)', () => {
    let seed = 4542;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let changed = 0;
    for (let run = 0; run < 300; run++) {
      const width = 320 + Math.floor(random() * 1300);
      const height = 320 + Math.floor(random() * 700);
      const r = Math.min(width, height) * (0.2 + random() * 0.3);
      const shape = disk(width, height, width / 2, height / 2, r);
      const chrome = [
        { x: 0, y: 0, width: 56, height: Math.min(height, 260) },
        { x: width - 150, y: 0, width: 150, height: 150 },
      ];
      const items = Array.from({ length: 1 + Math.floor(random() * 12) }, (_v, i) => {
        const angle = random() * 2 * Math.PI;
        const d = random() * r * 0.95;
        return item(`k${i}`, width / 2 + Math.cos(angle) * d, height / 2 + Math.sin(angle) * d, 40 + random() * 120);
      });
      const opts = { ...options, outline: shape, obstacles: chrome };
      const first = layoutCallouts(items, { width, height }, opts);
      const again = layoutCallouts(
        items,
        { width, height },
        { ...opts, previous: new Map(first.map((p) => [p.key, p])) },
      );
      if (JSON.stringify(again) !== JSON.stringify(first)) changed++;
    }
    expect(changed).toBe(0);
  });
});
