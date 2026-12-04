import * as THREE from 'three';
import { DEFAULT_CAMERA_POSITION, DEFAULT_TARGET, viewDirection, type ViewPreset } from '../scene/CameraActions';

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

/**
 * The orientation the camera arrives with after `view(preset, from)` (CameraActions): at the view's direction, looking
 * at the model, up +y. The cube steps from it while the flight there is still on its way.
 */
export function viewTurn(preset: ViewPreset, from?: ViewPreset): CameraTurn {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(...viewDirection(preset, from));
  camera.lookAt(0, 0, 0);
  const { x, y, z, w } = camera.quaternion;
  return [x, y, z, w] as const;
}

/** A number for CSS: 6 decimals, never `-0`. */
const css = (n: number) => String(Number(n.toFixed(6)) + 0);

/** matrix3d() values (column-major) of a 3 × 3 rotation given by its columns. */
const matrix3d = (c0: readonly number[], c1: readonly number[], c2: readonly number[]) =>
  `matrix3d(${[...c0, 0, ...c1, 0, ...c2, 0, 0, 0, 0, 1].map(css).join(', ')})`;

/** The camera's world rotation R as rows: its columns are the camera's right, up and back (towards the viewer). */
function rotation([x, y, z, w]: CameraTurn): number[][] {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

/**
 * The cube's turn as a column-major 4 × 4 list (matrix3d order): S·Rᵀ·S for the camera's world rotation R. Element
 * (row i, column j) is sᵢ·R[j][i]·sⱼ.
 */
export function cubeMatrix(turn: CameraTurn): number[] {
  const r = rotation(turn);
  const s = [1, -1, 1];
  const m: number[] = [];
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) m.push(s[i]! * r[j]![i]! * s[j]!);
    m.push(0);
  }
  m.push(0, 0, 0, 1);
  return m;
}

/** The four screen directions of the cube's arrows and edges, in their visual (and tab) order. */
export type CubeDirection = 'up' | 'left' | 'right' | 'down';
export const CUBE_DIRECTIONS: readonly CubeDirection[] = ['up', 'left', 'right', 'down'];

/**
 * Where the cube's arrows and edges lead (#280): the face nearest to the viewer and the faces beyond its four sides, as
 * the screen shows them. Looking straight at a face, its neighbours are hidden behind it; these are the way to them.
 */
export interface CubeNavigation extends Record<CubeDirection, ViewPreset> {
  /** The face the camera looks at most directly. An oblique view steps from this one. */
  front: ViewPreset;
  /**
   * The front face fills the view squarely (within {@link FACE_ON_DEGREES} of its axis, its sides level with the
   * screen's): the cube then offers the face's edges as buttons. Turned further, the neighbours are visible themselves.
   */
  faceOn: boolean;
}

/**
 * How far from head-on a face still counts as face-on: more than one keyboard turn (7.5°, CameraActions `ROTATE_STEP`),
 * less than two – the edge buttons sit where the face-on edges are drawn, 11° off they are still within 2 px of them.
 */
const FACE_ON_DEGREES = 11;
const FACE_ON_COS = Math.cos((FACE_ON_DEGREES * Math.PI) / 180);

const AXES = ['x', 'y', 'z'] as const;
const preset = (axis: number, value: number) => `${value < 0 ? '-' : '+'}${AXES[axis]!}` as ViewPreset;

/** The neighbours of the view the camera has now, from its orientation (a quaternion, as `onCameraTurn` reports). */
export function cubeNavigation(turn: CameraTurn): CubeNavigation {
  const r = rotation(turn);
  const column = (j: number) => [r[0]![j]!, r[1]![j]!, r[2]![j]!];
  const [right, up, back] = [column(0), column(1), column(2)];
  const largest = (v: readonly number[], skip = -1) =>
    [0, 1, 2].filter((i) => i !== skip).reduce((a, b) => (Math.abs(v[b]!) > Math.abs(v[a]!) ? b : a));
  // The camera sits on its "back" side of the target: that axis is the face in front. The screen's right is the
  // nearest of the two other axes, and the screen's up is the one left over.
  const frontAxis = largest(back);
  const rightAxis = largest(right, frontAxis);
  const upAxis = 3 - frontAxis - rightAxis;
  return {
    front: preset(frontAxis, back[frontAxis]!),
    faceOn: Math.abs(back[frontAxis]!) >= FACE_ON_COS && Math.abs(right[rightAxis]!) >= FACE_ON_COS,
    up: preset(upAxis, up[upAxis]!),
    left: preset(rightAxis, -right[rightAxis]!),
    right: preset(rightAxis, right[rightAxis]!),
    down: preset(upAxis, -up[upAxis]!),
  };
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

/**
 * How squarely a face has to look at the camera to show its label (#287): the cosine of at most 41° off its axis. Text
 * on a face seen more steeply is squashed (the +Y top in the default view to a sliver), so it stays blank – the face
 * is still named by its caption and `aria-label`. Two faces cannot both reach it (cos² 41° · 2 > 1): one label at most.
 */
const LABEL_FACING = 0.75;

/** The one face label the cube shows and its turn in the face's plane that makes it read level on the screen. */
export interface CubeLabel {
  preset: ViewPreset;
  /** Clockwise, in (−180, 180]: the label's right then points along the screen's right. */
  degrees: number;
}

/** Which face label to show for this camera orientation, and how to turn it (#287); `null` when none faces it. */
export function cubeLabel(turn: CameraTurn): CubeLabel | null {
  const m = cubeMatrix(turn);
  const screen = (v: Vec3): Vec3 => [
    m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
    m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
    m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
  ];
  const face = CUBE_FACES.find((f) => screen(f.normal)[2] >= LABEL_FACING);
  if (!face) return null;
  // The label's right is cos θ · right + sin θ · down in the face: level on the screen when its screen y is 0.
  const [rx, ry] = screen(face.right);
  const [dx, dy] = screen(face.down);
  let theta = Math.atan2(-ry, dy);
  if (Math.cos(theta) * rx + Math.sin(theta) * dx < 0) theta += Math.PI;
  let degrees = (theta * 180) / Math.PI;
  if (degrees > 180) degrees -= 360;
  if (degrees <= -180) degrees += 360;
  return { preset: face.preset, degrees: Number(degrees.toFixed(3)) + 0 };
}
