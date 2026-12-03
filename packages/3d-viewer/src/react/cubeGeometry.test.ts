import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA_POSITION, DEFAULT_TARGET, PRESET_DIRECTIONS, VIEW_PRESETS } from '../scene/CameraActions';
import { CUBE_FACES, cubeMatrix, cubeTransform, DEFAULT_CAMERA_TURN, faceTransform } from './cubeGeometry';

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
