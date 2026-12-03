import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PRESET_DIRECTIONS, viewDirection, type ViewPreset } from './CameraActions';
import { orbitPoint, type OrbitEnds } from './orbitPath';

// #268 DEVCR M2: preset and default-view flights orbit around the model instead of cutting through it.

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function ends(from: THREE.Vector3, to: THREE.Vector3, target = v(0, 0, 0), toTarget = target): OrbitEnds {
  return { startPos: from, targetPos: to, startTarget: target, endTarget: toTarget };
}

/** Closest distance of the sampled path to `centre`. */
function closest(flight: OrbitEnds, centre = v(0, 0, 0), steps = 200): number {
  let min = Infinity;
  const position = new THREE.Vector3();
  const target = new THREE.Vector3();
  for (let i = 0; i <= steps; i++) {
    orbitPoint(flight, i / steps, position, target);
    min = Math.min(min, position.distanceTo(centre));
  }
  return min;
}

/**
 * Largest change (degrees) of the picture's up direction between consecutive samples. The camera keeps up = +y
 * (OrbitControls, `lookAt`), so screen-up is the world up projected onto the image plane.
 */
function largestRoll(flight: OrbitEnds, steps = 400): number {
  const position = new THREE.Vector3();
  const target = new THREE.Vector3();
  let previous: THREE.Vector3 | null = null;
  let largest = 0;
  for (let i = 0; i <= steps; i++) {
    orbitPoint(flight, i / steps, position, target);
    const forward = target.clone().sub(position).normalize();
    const right = forward
      .clone()
      .cross(v(0, 1, 0))
      .normalize();
    const screenUp = right.clone().cross(forward).normalize();
    if (previous) largest = Math.max(largest, THREE.MathUtils.radToDeg(previous.angleTo(screenUp)));
    previous = screenUp;
  }
  return largest;
}

const preset = (name: keyof typeof PRESET_DIRECTIONS, distance = 3) =>
  v(...PRESET_DIRECTIONS[name])
    .normalize()
    .multiplyScalar(distance);

describe('orbitPoint (#268 flights around the target)', () => {
  // #280 (DEVCR M1): the cube's "Nahoru" from the front used to fly to the fixed +Y preset on the −z side, turning the
  // model half round on the way up.
  it.each(['+z', '-z', '+x', '-x'] as ViewPreset[])(
    '#280 a step from %s up or down to the pole is a pure pitch: the azimuth does not change, and neither on the way back',
    (side) => {
      for (const pole of ['+y', '-y'] as ViewPreset[]) {
        const at = (name: readonly number[]) => v(name[0]!, name[1]!, name[2]!).normalize().multiplyScalar(3);
        const sideAt = at(PRESET_DIRECTIONS[side]);
        const poleAt = at(viewDirection(pole, side));
        const azimuth = Math.atan2(sideAt.x, sideAt.z);
        for (const flight of [ends(sideAt, poleAt), ends(poleAt, sideAt)]) {
          for (let i = 0; i <= 20; i++) {
            const position = new THREE.Vector3();
            orbitPoint(flight, i / 20, position, new THREE.Vector3());
            const off = Math.atan2(position.x, position.z) - azimuth;
            expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off)))).toBeLessThan(1e-6);
          }
        }
      }
    },
  );

  it('#268 starts and ends exactly at the two camera positions and targets', () => {
    const flight = ends(v(-1.8, 0.6, 2.9), v(0, 0, -4), v(0, 0, 0), v(1, 0, 0));
    const position = new THREE.Vector3();
    const target = new THREE.Vector3();
    orbitPoint(flight, 0, position, target);
    expect(position.distanceTo(flight.startPos)).toBeLessThan(1e-9);
    expect(target.distanceTo(flight.startTarget)).toBeLessThan(1e-9);
    orbitPoint(flight, 1, position, target);
    expect(position.distanceTo(flight.targetPos)).toBeLessThan(1e-9);
    expect(target.distanceTo(flight.endTarget)).toBeLessThan(1e-9);
  });

  it('#268 front → back (antipodal) swings around the side, never through the model', () => {
    const flight = ends(v(0, 0, 3.14), v(0, 0, -3.14));
    expect(closest(flight)).toBeGreaterThan(3.14 * 0.999);
    // Around the vertical axis: the midpoint is beside the model, at its height.
    const mid = new THREE.Vector3();
    orbitPoint(flight, 0.5, mid, new THREE.Vector3());
    expect(Math.abs(mid.y)).toBeLessThan(1e-9);
    expect(Math.abs(mid.x)).toBeCloseTo(3.14, 6);
  });

  it('#268 default → back and default → side keep at least the smaller end distance from the centre', () => {
    const start = v(-1.8, 0.6, 2.9).normalize().multiplyScalar(3.14);
    for (const end of [v(0, 0, -3.14), v(3.14, 0, 0), v(0, 3.14, -0.0314)]) {
      expect(closest(ends(start, end))).toBeGreaterThan(3.14 * 0.999);
    }
  });

  it('#268 the distance changes smoothly between the two ends (zoomed in → fitted)', () => {
    const flight = ends(v(0, 0, 1), v(4, 0, 0));
    const position = new THREE.Vector3();
    orbitPoint(flight, 0.5, position, new THREE.Vector3());
    expect(position.length()).toBeCloseTo(2.5, 9);
    expect(closest(flight)).toBeGreaterThan(0.999);
  });

  it('#268 straight down to straight up (both on a pole) turns through the level view and arrives exactly', () => {
    const flight = ends(v(0, 3, 0), v(0, -3, 0));
    expect(closest(flight)).toBeGreaterThan(2.999);
    const position = new THREE.Vector3();
    orbitPoint(flight, 0.37, position, new THREE.Vector3());
    expect(position.toArray().every(Number.isFinite)).toBe(true);
    // Halfway it is level with the model (a real turn, not a camera that stays put), and it arrives below.
    orbitPoint(flight, 0.5, position, new THREE.Vector3());
    expect(Math.abs(position.y)).toBeLessThan(1e-9);
    expect(position.length()).toBeCloseTo(3, 9);
    orbitPoint(flight, 1, position, new THREE.Vector3());
    expect(position.distanceTo(flight.targetPos)).toBeLessThan(1e-9);
  });

  it('#268 the same direction (only the distance changes) is a straight dolly', () => {
    const flight = ends(v(0, 0, 2), v(0, 0, 6));
    const position = new THREE.Vector3();
    orbitPoint(flight, 0.25, position, new THREE.Vector3());
    expect(position.distanceTo(v(0, 0, 3))).toBeLessThan(1e-9);
  });

  it('#268 DEVCR N1: front ↔ top and a raised front → back never flip the picture (no pole crossing)', () => {
    // P, then ↑ a few times: the camera is raised straight above the front (azimuth exactly 0).
    const raisedFront = v(0, Math.sin(1.2), Math.cos(1.2)).multiplyScalar(3);
    for (const [from, to] of [
      [preset('+z'), preset('+y')],
      [preset('+y'), preset('+z')],
      [raisedFront, preset('-z')],
      [preset('+y'), preset('-z')],
      [preset('+x'), preset('+y')],
      // VUI: the view cube adds −Y and −X.
      [preset('+z'), preset('-y')],
      [preset('-y'), preset('-x')],
      [preset('+y'), preset('-y')],
    ] as const) {
      expect(largestRoll(ends(from, to)), `${from.toArray()} → ${to.toArray()}`).toBeLessThan(10);
      expect(closest(ends(from, to))).toBeGreaterThan(3 * 0.999);
    }
  });

  it('#268 DEVCR m1: a small turn is still a turn and ends exactly at the new direction', () => {
    const from = v(0, 0, 3);
    const to = v(3 * Math.sin(0.05), 0, 3 * Math.cos(0.05));
    const flight = ends(from, to);
    const position = new THREE.Vector3();
    orbitPoint(flight, 1, position, new THREE.Vector3());
    expect(position.distanceTo(to)).toBeLessThan(1e-9);
    orbitPoint(flight, 0.5, position, new THREE.Vector3());
    expect(Math.atan2(position.x, position.z)).toBeCloseTo(0.025, 9);
    expect(position.length()).toBeCloseTo(3, 9);
  });

  it('#268 the azimuth turns the shorter way round (default 3/4 front-left → back passes the left side)', () => {
    const start = v(-1.8, 0.6, 2.9).normalize().multiplyScalar(3);
    const position = new THREE.Vector3();
    orbitPoint(ends(start, preset('-z')), 0.5, position, new THREE.Vector3());
    expect(position.x).toBeLessThan(-2);
  });

  it('#268 from straight above, the flight descends in the plane of its end (no spin around the pole)', () => {
    const flight = ends(v(0, 3, 0), v(3, 0, 0));
    const position = new THREE.Vector3();
    for (let i = 0; i <= 50; i++) {
      orbitPoint(flight, i / 50, position, new THREE.Vector3());
      expect(Math.abs(position.z)).toBeLessThan(1e-9);
    }
    expect(position.distanceTo(flight.targetPos)).toBeLessThan(1e-9);
  });

  it('#268 the shorter way also across ±π the other way round (from back-right to back-left passes the back)', () => {
    const from = v(3 * Math.sin(Math.PI - 0.3), 0, 3 * Math.cos(Math.PI - 0.3));
    const to = v(3 * Math.sin(-(Math.PI - 0.3)), 0, 3 * Math.cos(-(Math.PI - 0.3)));
    const position = new THREE.Vector3();
    orbitPoint(ends(from, to), 0.5, position, new THREE.Vector3());
    expect(position.distanceTo(v(0, 0, -3))).toBeLessThan(1e-9);
    orbitPoint(ends(to, from), 0.5, position, new THREE.Vector3());
    expect(position.distanceTo(v(0, 0, -3))).toBeLessThan(1e-9);
  });
});
