import * as THREE from 'three';
import { DEFAULT_CAMERA_POSITION, DEFAULT_TARGET, type ViewPreset } from '../scene/CameraActions';

/**
 * Geometry of the view cube (VUI): a CSS 3D cube whose faces are the model's axes, turned the way the camera sees them.
 * No second WebGL context: the scene reports the camera's orientation (`onCameraTurn`), this turns it into CSS.
 *
 * Coordinates of the cube are the model's (world) axes with y flipped, because CSS has y down: x right, y down,
 * z towards the viewer. World +Y (up) is therefore the cube's −y. The cube's transform is S·Rᵀ·S (Rᵀ: world → camera,
 * S = diag(1, −1, 1)), a proper rotation, so face texts are never mirrored.
 */

/** Camera orientation, a quaternion `[x, y, z, w]` (as `SceneCallbacks.onCameraTurn` reports it). */
export type CameraTurn = readonly [number, number, number, number];

type Vec3 = readonly [number, number, number];

export interface CubeFace {
  preset: ViewPreset;
  /** Text on the face: the axis with its sign (U+2212 for minus). */
  text: string;
  /** Outward normal, in cube (CSS) coordinates. */
  normal: Vec3;
  /**
   * The face's own right and down, in cube coordinates: what is right and down on the screen when the camera looks
   * from this axis (the preset view), so its text is upright then. ±Y: the model's +z side at the top of the screen,
   * as the ±Y presets show it (CameraActions `PRESET_DIRECTIONS`).
   */
  right: Vec3;
  down: Vec3;
}

/** The six faces, in the order of `VIEW_PRESETS` (also the tab order). */
export const CUBE_FACES: readonly CubeFace[] = [
  { preset: '+x', text: '+X', normal: [1, 0, 0], right: [0, 0, -1], down: [0, 1, 0] },
  { preset: '-x', text: '−X', normal: [-1, 0, 0], right: [0, 0, 1], down: [0, 1, 0] },
  { preset: '+y', text: '+Y', normal: [0, -1, 0], right: [-1, 0, 0], down: [0, 0, -1] },
  { preset: '-y', text: '−Y', normal: [0, 1, 0], right: [1, 0, 0], down: [0, 0, -1] },
  { preset: '+z', text: '+Z', normal: [0, 0, 1], right: [1, 0, 0], down: [0, 1, 0] },
  { preset: '-z', text: '−Z', normal: [0, 0, -1], right: [-1, 0, 0], down: [0, 1, 0] },
];

/** The camera of a new scene (SceneSetup), so the cube is right before the first frame reports. */
export const DEFAULT_CAMERA_TURN: CameraTurn = (() => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(...DEFAULT_CAMERA_POSITION);
  camera.lookAt(...DEFAULT_TARGET);
  const { x, y, z, w } = camera.quaternion;
  return [x, y, z, w] as const;
})();

/** A number for CSS: 6 decimals, never `-0`. */
const css = (n: number) => String(Number(n.toFixed(6)) + 0);

/** matrix3d() values (column-major) of a 3 × 3 rotation given by its columns. */
const matrix3d = (c0: readonly number[], c1: readonly number[], c2: readonly number[]) =>
  `matrix3d(${[...c0, 0, ...c1, 0, ...c2, 0, 0, 0, 0, 1].map(css).join(', ')})`;

/**
 * The cube's turn as a column-major 4 × 4 list (matrix3d order): S·Rᵀ·S for the camera's world rotation R. Element
 * (row i, column j) is sᵢ·R[j][i]·sⱼ.
 */
export function cubeMatrix([x, y, z, w]: CameraTurn): number[] {
  const r = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const s = [1, -1, 1];
  const m: number[] = [];
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) m.push(s[i]! * r[j]![i]! * s[j]!);
    m.push(0);
  }
  m.push(0, 0, 0, 1);
  return m;
}

/** The CSS transform of the cube for this camera orientation. */
export function cubeTransform(turn: CameraTurn): string {
  const m = cubeMatrix(turn);
  return matrix3d(m.slice(0, 3), m.slice(4, 7), m.slice(8, 11));
}

/** The CSS transform of a face: turned onto its axis, then moved out by half the cube (`--cube-half`). */
export function faceTransform(face: CubeFace): string {
  return `${matrix3d(face.right, face.down, face.normal)} translateZ(var(--cube-half))`;
}
