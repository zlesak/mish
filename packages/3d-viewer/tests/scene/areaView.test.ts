import { describe, expect, it } from 'vitest';
import { computeAreaFocus, type AreaMask, type FocusView } from '../../src/scene/areaFocus';
import { viewDistance } from '../../src/scene/areaView';
import { DEFAULT_VIEW_DIRECTION } from '../../src/scene/CameraActions';
import type { Vec3 } from '../../src/scene/vec3';
import { dot, grid, len, SAMPLING, sphere, unit, VIEW } from '../meshFixtures';

// #1001: from which side and how far the camera looks at an area, by the shape of the area. A unit sphere; its areas
// are told by the points they hold.

const SIZE = 256;

function maskOf(area: (p: Vec3) => boolean): AreaMask {
  const inside = new Uint8Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++)
      inside[y * SIZE + x] = area(sphere()((x + 0.5) / SIZE, 1 - (y + 0.5) / SIZE)) ? 1 : 0;
  return { inside, width: SIZE, height: SIZE };
}

const ball = grid('koule', sphere(), 96, 48);
const front = unit(DEFAULT_VIEW_DIRECTION);
const view = { ...VIEW, preferred: [front] };
const PHONE: FocusView = { ...view, aspect: 0.55 };
const focusOn = (area: (p: Vec3) => boolean, with_: FocusView = view, also?: (p: Vec3) => boolean) =>
  computeAreaFocus({
    meshes: [ball],
    mask: maskOf(area),
    also: also && maskOf(also),
    sampling: SAMPLING,
    view: with_,
  })!;

const around = (axis: Vec3, angle: number) => (p: Vec3) => dot(p, unit(axis)) > Math.cos(angle);

/** The share of a list of points of the ball turned enough towards the camera. */
function seen(direction: Vec3, points: Vec3[]) {
  return points.filter((p) => dot(unit(p), direction) > 0.25).length / points.length;
}
const circle = (y: number) => Array.from({ length: 36 }, (_v, i): Vec3 => [Math.cos(i / 5.73), y, Math.sin(i / 5.73)]);

const cases: {
  name: string;
  area: (p: Vec3) => boolean;
  /** What the chosen direction has to do. */
  shows: (direction: Vec3) => void;
}[] = [
  {
    name: 'a ring around the equator: from a side, never from below or above',
    area: (p) => Math.abs(p[1]) < 0.12,
    shows: (d) => {
      expect(Math.abs(d[1])).toBeLessThan(0.55);
      expect(seen(d, circle(0))).toBeGreaterThan(0.35);
    },
  },
  {
    name: 'a ring around a meridian through front and back: its shape is seen, not its edge',
    area: (p) => Math.abs(p[0]) < 0.12,
    shows: (d) => expect(Math.abs(d[0])).toBeGreaterThan(0.2),
  },
  {
    name: 'two parts far apart: both in one view',
    area: (p) => around([1, 0, 0.8], 0.3)(p) || around([-1, 0, 0.8], 0.3)(p),
    shows: (d) => {
      expect(dot(d, unit([1, 0, 0.8]))).toBeGreaterThan(0.25);
      expect(dot(d, unit([-1, 0, 0.8]))).toBeGreaterThan(0.25);
    },
  },
  {
    name: 'two opposite parts: one of them head on, the larger',
    area: (p) => around([0, 0, -1], 0.4)(p) || around([0, 0, 1], 0.25)(p),
    shows: (d) => expect(dot(d, [0, 0, -1])).toBeGreaterThan(0.8),
  },
  {
    name: 'a tiny area at the back',
    area: around([0.2, 0.1, -1], 0.08),
    shows: (d) => expect(dot(d, unit([0.2, 0.1, -1]))).toBeGreaterThan(0.6),
  },
  {
    name: 'an area on the underside: from below',
    area: around([0, -1, 0], 0.4),
    shows: (d) => expect(d[1]).toBeLessThan(-0.6),
  },
  {
    name: 'one patch well visible in the default view: the view stays',
    area: around([0, 0, 1], 0.5),
    shows: (d) => expect(dot(d, front)).toBeGreaterThan(0.9999),
  },
  {
    name: 'one patch on the other side: turned to it',
    area: around([1, 0, -1], 0.4),
    shows: (d) => expect(dot(d, unit([1, 0, -1]))).toBeGreaterThan(0.75),
  },
];

describe('#1001 the camera for a chosen area', () => {
  for (const { name, area, shows } of cases)
    it(name, () => {
      for (const with_ of [view, PHONE]) {
        const focus = focusOn(area, with_);
        shows(focus.direction);
        // A compact model: around its middle, never so close that it stops being recognisable, never farther than the
        // whole model's view.
        expect(len(focus.look)).toBeLessThan(1e-6);
        const whole = viewDistance({ ...focus.framing, window: Number.POSITIVE_INFINITY }, with_);
        expect(focus.distance).toBeGreaterThanOrEqual(whole * 0.62 - 1e-6);
        expect(focus.distance).toBeLessThanOrEqual(whole + 1e-6);
      }
    });

  it('a small area is brought closer than a large one', () => {
    expect(focusOn(around([0, 0, 1], 0.1)).distance).toBeLessThan(focusOn(around([0, 0, 1], 1.4)).distance);
  });

  it('a result: one view shows the correct and the chosen area', () => {
    const right = around([1, 0, 0.2], 0.3);
    const chosen = around([0, 0, 1], 0.3);
    expect(dot(focusOn(right).direction, unit([0, 0, 1]))).toBeLessThan(0.9);
    const both = focusOn(right, view, chosen).direction;
    expect(dot(both, unit([1, 0, 0.2]))).toBeGreaterThan(0.25);
    expect(dot(both, [0, 0, 1])).toBeGreaterThan(0.25);
  });

  // The chosen area in several parts on the other side must not outvote the one correct part.
  for (const count of [3, 4])
    it(`a result with the chosen area in ${count} parts opposite: the correct one is well visible`, () => {
      const parts: Vec3[] = [
        [0, 0, -1],
        [0, 0.8, -1],
        [0, -0.8, -1],
        [-0.6, 0, -1],
      ];
      const chosen = (p: Vec3) => parts.slice(0, count).some((axis) => around(axis, 0.22)(p));
      for (const with_ of [view, PHONE])
        expect(dot(focusOn(around([0, 0, 1], 0.5), with_, chosen).direction, [0, 0, 1])).toBeGreaterThan(0.7);
    });

  it('a result with the two on opposite sides looks at the correct one', () => {
    const both = focusOn(around([0, 0, -1], 0.3), view, around([0, 0, 1], 0.3)).direction;
    expect(dot(both, [0, 0, -1])).toBeGreaterThan(0.7);
  });
});

// A long bone: eight times as long as it is wide, along +y.
const bone = grid('kost', (u, v) => [sphere()(u, v)[0], sphere()(u, v)[1] * 8, sphere()(u, v)[2]], 96, 48);
const onBone = (area: (p: Vec3) => boolean, with_: FocusView) =>
  computeAreaFocus({ meshes: [bone], mask: maskOf(area), sampling: SAMPLING, view: with_ })!;

describe('#1001 an area at the end of a long model', () => {
  // The top of the bone; `area` points are those of the unit sphere it is stretched from.
  const top = (p: Vec3) => p[1] > 0.96;

  for (const with_ of [view, PHONE])
    it(`is brought close, with its whole end in view (aspect ${with_.aspect})`, () => {
      const focus = onBone(top, with_);
      // Looked at on the long axis, level with the end: turning across it stays around the middle.
      expect(focus.look[0]).toBeCloseTo(0, 6);
      expect(focus.look[2]).toBeCloseTo(0, 6);
      expect(focus.look[1]).toBeGreaterThan(5);
      // The window's smaller side takes in a little more than the bone is wide, less than a quarter of its length.
      const halfV = with_.fovY / 2;
      const half = Math.min(halfV, Math.atan(Math.tan(halfV) * with_.aspect));
      const window = 2 * (focus.distance - focus.framing.depth) * Math.tan(half);
      expect(window).toBeGreaterThanOrEqual(2.4 - 1e-6);
      expect(window).toBeLessThan(4);
      // The very end of the bone is inside it.
      expect(8 - focus.look[1]).toBeLessThanOrEqual(window / 2 + 1e-6);
    });

  it('a long area takes the bone back towards its middle', () => {
    const focus = onBone((p) => p[0] > 0.5 && Math.abs(p[1]) < 0.9, view);
    expect(Math.abs(focus.look[1])).toBeLessThan(1e-6);
  });
});
