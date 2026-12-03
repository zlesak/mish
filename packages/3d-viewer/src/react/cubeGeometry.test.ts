import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAMERA_POSITION,
  DEFAULT_TARGET,
  PRESET_DIRECTIONS,
  VIEW_PRESETS,
  viewDirection,
  type ViewPreset,
} from '../scene/CameraActions';
import {
  CUBE_DIRECTIONS,
  CUBE_FACES,
  cubeLabel,
  cubeMatrix,
  cubeNavigation,
  cubeTransform,
  DEFAULT_CAMERA_TURN,
  faceTransform,
  viewTurn,
} from './cubeGeometry';

// VUI: the view cube is CSS 3D. Its transform turns the model's axes the way the camera sees them; each face lies on
// its axis. Checked here with the matrices themselves (jsdom draws nothing): the face of the axis the camera looks
// from points at the viewer, and its text is upright – the screen's right and down are the face's right and down.

type Vec = [number, number, number];

/** The camera's orientation as OrbitControls leaves it: at `direction` from the target, looking at it, up +y. */
function cameraFrom(direction: readonly number[]): [number, number, number, number] {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(direction[0]!, direction[1]!, direction[2]!).normalize().multiplyScalar(5);
  camera.lookAt(0, 0, 0);
  return camera.quaternion.toArray() as [number, number, number, number];
}

/** Rows of the 3 × 3 rotation in a matrix3d() list (column-major). */
const apply = (m: readonly number[], v: Vec): Vec => [
  m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
  m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
  m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
];

const close = (a: Vec, b: Vec, digits = 1) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, digits));

describe('VUI view cube geometry', () => {
  it('has one face per preset view, in the order of VIEW_PRESETS, labelled by axis', () => {
    expect(CUBE_FACES.map((f) => f.preset)).toEqual([...VIEW_PRESETS]);
    expect(CUBE_FACES.map((f) => f.text)).toEqual(['+X', '−X', '+Y', '−Y', '+Z', '−Z']);
  });

  it('every face basis is a proper rotation (right × down = outward normal), so no face text is mirrored', () => {
    for (const face of CUBE_FACES) {
      const right = new THREE.Vector3(...face.right);
      const down = new THREE.Vector3(...face.down);
      expect(
        right
          .clone()
          .cross(down)
          .toArray()
          .map((n) => n + 0),
      ).toEqual([...face.normal]);
    }
  });

  it.each(VIEW_PRESETS)(
    'seen from %s (the preset view), that face points at the viewer with upright text',
    (preset) => {
      const m = cubeMatrix(cameraFrom(PRESET_DIRECTIONS[preset]));
      const face = CUBE_FACES.find((f) => f.preset === preset)!;
      // CSS axes: x right, y down, z towards the viewer.
      close(apply(m, [...face.normal] as Vec), [0, 0, 1]);
      close(apply(m, [...face.right] as Vec), [1, 0, 0]);
      close(apply(m, [...face.down] as Vec), [0, 1, 0]);
    },
  );

  it('the +Y face is the top of the cube in the default view (the model’s up is the screen’s up)', () => {
    const m = cubeMatrix(DEFAULT_CAMERA_TURN);
    const up = CUBE_FACES.find((f) => f.preset === '+y')!;
    // Screen up is CSS −y.
    expect(apply(m, [...up.normal] as Vec)[1]).toBeLessThan(-0.5);
    // DEFAULT_CAMERA_TURN is the camera of a new scene (SceneSetup: DEFAULT_CAMERA_POSITION looking at DEFAULT_TARGET).
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(...DEFAULT_CAMERA_POSITION);
    camera.lookAt(...DEFAULT_TARGET);
    DEFAULT_CAMERA_TURN.forEach((x, i) => expect(x).toBeCloseTo(camera.quaternion.toArray()[i]!, 9));
  });

  it('writes CSS transforms: matrix3d of the turn, and each face turned onto its axis, then moved out by half the cube', () => {
    expect(cubeTransform([0, 0, 0, 1])).toBe('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)');
    // Seen from +Z with the camera's y flipped into CSS's y: the identity, never −0.
    expect(cubeTransform(cameraFrom([0, 0, 1]))).not.toContain('-0,');
    const plusX = CUBE_FACES.find((f) => f.preset === '+x')!;
    expect(faceTransform(plusX)).toBe(
      'matrix3d(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1) translateZ(var(--cube-half))',
    );
  });
});

// #280: looking straight at a face, the other faces are hidden behind it. The cube's arrows and the edges of the face
// in front go to the neighbouring faces: the one whose side of the cube lies in that direction on the screen.
describe('#280 neighbours of the view (cubeNavigation)', () => {
  type Neighbours = Record<'left' | 'right' | 'up' | 'down', ViewPreset>;
  // What a person sees: from +Z (the front of a model facing +z) +X is on the right and +Y on top; from above (+Y,
  // the +z side at the top of the screen, CameraActions PRESET_DIRECTIONS) +X is on the left.
  const NEIGHBOURS: Record<ViewPreset, Neighbours> = {
    '+z': { left: '-x', right: '+x', up: '+y', down: '-y' },
    '-z': { left: '+x', right: '-x', up: '+y', down: '-y' },
    '+x': { left: '+z', right: '-z', up: '+y', down: '-y' },
    '-x': { left: '-z', right: '+z', up: '+y', down: '-y' },
    '+y': { left: '+x', right: '-x', up: '+z', down: '-z' },
    '-y': { left: '-x', right: '+x', up: '+z', down: '-z' },
  };

  it.each(VIEW_PRESETS)('#280 seen from %s: that face is in front, face-on, with its four neighbours', (preset) => {
    const nav = cubeNavigation(cameraFrom(PRESET_DIRECTIONS[preset]));
    expect(nav.front).toBe(preset);
    expect(nav.faceOn).toBe(true);
    const { left, right, up, down } = nav;
    expect({ left, right, up, down }).toEqual(NEIGHBOURS[preset]);
    // The same thing the cube draws: the face beyond the right edge is the one whose normal is this face's right.
    const face = CUBE_FACES.find((f) => f.preset === preset)!;
    expect(CUBE_FACES.find((f) => f.preset === right)!.normal).toEqual(face.right);
    expect(CUBE_FACES.find((f) => f.preset === down)!.normal).toEqual(face.down);
  });

  // DEVCR M1: over the poles. A step up or down from a side face arrives with that face on the side of the screen it
  // left by, so the opposite arrow goes back and the same arrow goes on to the face behind.
  const OPPOSITE: Record<string, ViewPreset> = { '+z': '-z', '-z': '+z', '+x': '-x', '-x': '+x' };
  it.each(['+z', '-z', '+x', '-x'] as ViewPreset[])(
    '#280 from %s: up then down, and down then up, return to it; twice the same way reaches the opposite face',
    (side) => {
      const start = cubeNavigation(viewTurn(side));
      const above = cubeNavigation(viewTurn(start.up, side));
      expect(above).toMatchObject({ front: '+y', faceOn: true, down: side, up: OPPOSITE[side] });
      const below = cubeNavigation(viewTurn(start.down, side));
      expect(below).toMatchObject({ front: '-y', faceOn: true, up: side, down: OPPOSITE[side] });
      // A pure pitch: what was to the left and right of the side face still is.
      for (const pole of [above, below]) {
        expect(pole.left).toBe(start.left);
        expect(pole.right).toBe(start.right);
      }
    },
  );

  it('#280 viewTurn is the orientation the camera arrives with: the scene’s own direction, up +y', () => {
    for (const preset of VIEW_PRESETS) {
      const same = (a: readonly number[], b: readonly number[]) =>
        expect(Math.abs(a.reduce((sum, n, i) => sum + n * b[i]!, 0))).toBeCloseTo(1, 12);
      same(viewTurn(preset), cameraFrom(viewDirection(preset)));
      same(viewTurn(preset, '+x'), cameraFrom(viewDirection(preset, '+x')));
    }
    // The face click keeps the fixed top view (+z side at the top of the screen).
    expect(cubeNavigation(viewTurn('+y'))).toMatchObject({ up: '+z', down: '-z', left: '+x', right: '-x' });
  });

  it('#280 an oblique view steps from its nearest face (the default 3/4 view: from +Z), and is not face-on', () => {
    const nav = cubeNavigation(DEFAULT_CAMERA_TURN);
    expect(nav).toEqual({ front: '+z', faceOn: false, ...NEIGHBOURS['+z'] });
    // Past 45° the nearest face is the next one.
    expect(cubeNavigation(cameraFrom([-1, 0, 0.9])).front).toBe('-x');
    expect(cubeNavigation(cameraFrom([0.2, 1, 0.3])).front).toBe('+y');
  });

  it('#280 face-on holds for one keyboard turn (7.5°) and ends with the second; a face turned in its plane is not face-on', () => {
    const yaw = (degrees: number) => {
      const a = THREE.MathUtils.degToRad(degrees);
      return cameraFrom([Math.sin(a), 0, Math.cos(a)]);
    };
    expect(cubeNavigation(yaw(7.5)).faceOn).toBe(true);
    expect(cubeNavigation(yaw(15)).faceOn).toBe(false);
    // The same upwards (↑ pressed once, twice): the sides stay level with the screen, the face tilts away.
    const pitch = (degrees: number) => {
      const a = THREE.MathUtils.degToRad(degrees);
      return cameraFrom([0, Math.sin(a), Math.cos(a)]);
    };
    expect(cubeNavigation(pitch(7.5)).faceOn).toBe(true);
    expect(cubeNavigation(pitch(15)).faceOn).toBe(false);
    // From above, turned 45° around the pole: +Y fills the view, but as a diamond – its edges are not left/right/up/down.
    const diamond = cubeNavigation(cameraFrom([0.007, 1, -0.007]));
    expect(diamond.front).toBe('+y');
    expect(diamond.faceOn).toBe(false);
  });

  it('#280 from any view the four directions are four different faces, none the front or its opposite', () => {
    const axis = (preset: ViewPreset) => preset[1];
    for (let i = 0; i < 200; i++) {
      // Deterministic spread of directions over the sphere (golden-angle spiral), poles excluded as in the orbit.
      const y = 0.98 - (1.96 * i) / 199;
      const a = i * 2.399963;
      const r = Math.sqrt(1 - y * y);
      const nav = cubeNavigation(cameraFrom([r * Math.cos(a), y, r * Math.sin(a)]));
      const targets = CUBE_DIRECTIONS.map((direction) => nav[direction]);
      expect(new Set(targets).size).toBe(4);
      expect(targets.map(axis)).not.toContain(axis(nav.front));
      expect(axis(nav.left)).toBe(axis(nav.right));
      expect(axis(nav.up)).toBe(axis(nav.down));
    }
  });
});

// #287: no squashed text on the cube. Only the face that looks at the camera (at most 41° off) shows its label, and the
// label is turned in the face's plane so it reads level on the screen – also on the top and bottom faces, whatever way
// the camera arrived there.
describe('#287 readable face labels (cubeLabel)', () => {
  /** The label's own right, on the screen (CSS x right, y down), turned by `degrees` in its face's plane. */
  const labelRight = (turn: readonly [number, number, number, number], preset: ViewPreset, degrees: number) => {
    const face = CUBE_FACES.find((f) => f.preset === preset)!;
    const m = cubeMatrix(turn);
    const a = THREE.MathUtils.degToRad(degrees);
    const right = face.right.map((r, i) => Math.cos(a) * r + Math.sin(a) * face.down[i]!) as Vec;
    return apply(m, right);
  };

  it.each(VIEW_PRESETS)('seen from %s, only that face is labelled, upright (no turn)', (preset) => {
    const label = cubeLabel(cameraFrom(PRESET_DIRECTIONS[preset]));
    expect(label?.preset).toBe(preset);
    expect(label!.degrees).toBeCloseTo(0, 3);
  });

  it('the default 3/4 view labels +Z only (the steep +Y top and the −X side stay blank)', () => {
    expect(cubeLabel(DEFAULT_CAMERA_TURN)?.preset).toBe('+z');
  });

  it('between two faces (45°) neither is labelled: each would be squashed to 71 %', () => {
    expect(cubeLabel(cameraFrom([1, 0, 1]))).toBeNull();
    expect(cubeLabel(cameraFrom([0, 1, 1]))).toBeNull();
  });

  it('over the top and back the top and bottom labels are turned level, not upside down or sideways', () => {
    for (const side of ['+z', '-z', '+x', '-x'] as ViewPreset[]) {
      for (const pole of ['+y', '-y'] as ViewPreset[]) {
        const turn = viewTurn(pole, side);
        const label = cubeLabel(turn)!;
        expect(label.preset).toBe(pole);
        const [x, y] = labelRight(turn, pole, label.degrees);
        expect(y).toBeCloseTo(0, 4);
        expect(x).toBeGreaterThan(0.99);
      }
    }
  });

  it('from any view the shown label reads left to right along the screen, and faces the camera by 0.75 at least', () => {
    let shown = 0;
    for (let i = 0; i < 200; i++) {
      const y = 0.98 - (1.96 * i) / 199;
      const a = i * 2.399963;
      const r = Math.sqrt(1 - y * y);
      const turn = cameraFrom([r * Math.cos(a), y, r * Math.sin(a)]);
      const label = cubeLabel(turn);
      if (!label) continue;
      shown++;
      const face = CUBE_FACES.find((f) => f.preset === label.preset)!;
      expect(apply(cubeMatrix(turn), [...face.normal] as Vec)[2]).toBeGreaterThanOrEqual(0.75);
      const [x, yy] = labelRight(turn, label.preset, label.degrees);
      expect(yy).toBeCloseTo(0, 4);
      expect(x).toBeGreaterThan(0);
      expect(label.degrees).toBeGreaterThan(-180);
      expect(label.degrees).toBeLessThanOrEqual(180);
    }
    // Most views have a face that looks at the camera.
    expect(shown).toBeGreaterThan(100);
  });
});
