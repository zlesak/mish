import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/**
 * The preset views (#268), one per axis of the model's space: the camera looks from that side of the model along the
 * axis (VUI: the view cube's faces). Named by axis, not "front" or "top": which side is the front or the top depends on
 * how the model sits in X, Y and Z.
 */
export type ViewPreset = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

/** Every preset view, in the order of the view cube's faces (and of the tab order). */
export const VIEW_PRESETS: readonly ViewPreset[] = ['+x', '-x', '+y', '-y', '+z', '-z'];

/**
 * The camera movements the viewer offers, as named operations.
 *
 * Extracted so that the control panel and the keyboard drive exactly the same code. They used to be
 * unrelated: the panel's arrows were wired to mouse events only, and the scene had no key handling at
 * all — the string "keydown" did not appear anywhere in the Three.js layer — so a keyboard user could
 * neither turn the model nor zoom it.
 */
export interface CameraActions {
  rotateUp(): void;
  rotateDown(): void;
  rotateLeft(): void;
  rotateRight(): void;
  zoomIn(): void;
  zoomOut(): void;
  /** Pan (#268): the camera and its target move together; "right" shows what is to the right of the view. */
  panUp(): void;
  panDown(): void;
  panLeft(): void;
  panRight(): void;
  /** The default view of the model ("Výchozí pohled"). */
  reset(): void;
  /**
   * One of the preset views (#268). `from` (#280): the face a step of the view cube comes from; a step to ±Y then
   * arrives turned so that the opposite step leads back ({@link viewDirection}). #290: an edge or corner of the view
   * cube is a vector of signs (`[1, 0, 1]`: from +X and +Z), looked at from its (normalised) direction.
   */
  view(preset: ViewPreset | readonly [number, number, number], from?: ViewPreset): void;
}

/** What the scene tells the camera operations about the model on screen (#268). */
export interface CameraActionOptions {
  /** Radius of the current model's bounding sphere; `null` = no model (steps are then not scaled to it). */
  getModelRadius?: () => number | null;
  /**
   * Shows the whole model seen from `direction` (unit vector from the model's centre towards the camera). Without it a
   * preset turns the camera around the current target, keeping the distance.
   */
  viewFrom?: (direction: THREE.Vector3) => void;
}

/**
 * The full rotation step, in radians (7.5°), taken when the camera is at the model's fitted distance or farther. The
 * old fixed 0.1 rad did not care how close the camera was: zoomed in on a detail, one press threw it out of view.
 */
export const ROTATE_STEP = Math.PI / 24;

/**
 * Distance, in model radii, from which the full rotation step applies: about where the default view puts a model
 * (45° field of view, margin 1.2 → 3.1 radii). Closer, the step shrinks in proportion, down to {@link MIN_ROTATE_SHARE}.
 */
const FITTED_DISTANCE_RADII = 3;
const MIN_ROTATE_SHARE = 0.25;

/**
 * One zoom step divides (in) or multiplies (out) the camera distance by this factor (#268). The old step moved a fixed
 * 0.5 scene units: a leap for a small model, nothing for a large one.
 */
export const ZOOM_FACTOR = 1.2;

/** One pan step moves the view by this share of its visible height at the target. */
const PAN_SHARE = 0.1;

/** Where a new scene puts the camera and its orbit target (SceneSetup); the default view looks from there. */
export const DEFAULT_CAMERA_POSITION = [-1.8, 0.6, 2.7] as const;
export const DEFAULT_TARGET = [0, 0, -0.2] as const;

/**
 * Direction of "Výchozí pohled" (#268, DEVCR M1): the initial 3/4 front view, from the default target towards the
 * default camera. Fixed, so the button restores it from any angle instead of recentring the current one.
 */
export const DEFAULT_VIEW_DIRECTION: readonly [number, number, number] = (() => {
  const d = new THREE.Vector3(...DEFAULT_CAMERA_POSITION).sub(new THREE.Vector3(...DEFAULT_TARGET)).normalize();
  return [d.x, d.y, d.z] as const;
})();

/**
 * Directions (from the model towards the camera) of the preset views. ±Y are a hair off the pole, so the orbit keeps an
 * up direction: +Y towards −z, −Y towards +z, so in both the +z side is at the top of the screen (for a model facing
 * +z, the glTF forward, its front is at the top, as in anatomical superior and inferior views).
 */
export const PRESET_DIRECTIONS: Readonly<Record<ViewPreset, readonly [number, number, number]>> = {
  '+x': [1, 0, 0],
  '-x': [-1, 0, 0],
  '+y': [0, 1, -0.01],
  '-y': [0, -1, 0.01],
  '+z': [0, 0, 1],
  '-z': [0, 0, -1],
};

/** How far off the pole the ±Y views are (see {@link PRESET_DIRECTIONS}). */
const POLE_OFFSET = 0.01;

/**
 * The direction of a view (from the model towards the camera). A step of the view cube's arrows and edges (#280) says
 * which face it comes `from`: going up or down from a side face, the pole is approached a hair towards that face
 * instead of the fixed side. The face left is then at the bottom of the screen (after "up") or at the top (after
 * "down"), so the opposite step returns to it and the same step again goes on to the face behind – and the flight
 * there is a pure pitch, where the fixed +Y (on the −z side) turned the model half round on the way up from the front.
 * Without `from` (a face of the cube, H / Shift + H) the pole views keep their one orientation.
 */
export function viewDirection(preset: ViewPreset, from?: ViewPreset): readonly [number, number, number] {
  const fixed = PRESET_DIRECTIONS[preset];
  const side = from ? PRESET_DIRECTIONS[from] : null;
  // Only a pole has a choice, and only a side face is a side to come from.
  if (!side || fixed[1] === 0 || side[1] !== 0) return fixed;
  return [side[0] * POLE_OFFSET, fixed[1], side[2] * POLE_OFFSET];
}

/** How long a camera flight takes, in ms (the scene's eased flights; the view cube steps from its destination). */
export const FLIGHT_MS = 1500;

/**
 * Builds the camera operations for one scene.
 *
 * @param controls - OrbitControls holding the orbit target and the distance limits
 * @param camera - the camera to move
 * @param renderFn - called after every change so the frame is redrawn
 * @param centerCameraFn - restores the default view of the current model
 * @param options - model size and the scene's preset-view hook (#268)
 * @returns the operations, each of which redraws
 */
export function createCameraActions(
  controls: OrbitControls,
  camera: THREE.PerspectiveCamera,
  renderFn: () => void,
  centerCameraFn: () => void,
  options: CameraActionOptions = {},
): CameraActions {
  const distance = () => camera.position.distanceTo(controls.target);

  const commit = (): void => {
    controls.update();
    renderFn();
  };

  /** Rotation step scaled to how close the camera is to the model, relative to its size. */
  const rotateStep = (): number => {
    const radius = options.getModelRadius?.() ?? null;
    if (!radius || radius <= 0) return ROTATE_STEP;
    const share = distance() / (radius * FITTED_DISTANCE_RADII);
    return ROTATE_STEP * Math.min(1, Math.max(MIN_ROTATE_SHARE, share));
  };

  const orbit = (mutate: (spherical: THREE.Spherical, step: number) => void): void => {
    const step = rotateStep();
    const spherical = new THREE.Spherical();
    const offset = new THREE.Vector3();
    offset.copy(camera.position).sub(controls.target);
    spherical.setFromVector3(offset);
    mutate(spherical, step);
    offset.setFromSpherical(spherical);
    camera.position.copy(controls.target).add(offset);
    commit();
  };

  /** Multiplies the distance to the target by `factor`, within the orbit limits. */
  const dolly = (factor: number): void => {
    const current = distance();
    if (current <= 0) return;
    const next = Math.min(controls.maxDistance, Math.max(controls.minDistance, current * factor));
    const offset = camera.position
      .clone()
      .sub(controls.target)
      .multiplyScalar(next / current);
    camera.position.copy(controls.target).add(offset);
    commit();
  };

  /** Moves camera and target along the view's right (`x`) and up (`y`) vectors, in shares of the visible height. */
  const pan = (x: number, y: number): void => {
    const forward = controls.target.clone().sub(camera.position).normalize();
    const right = forward.clone().cross(camera.up).normalize();
    const up = right.clone().cross(forward).normalize();
    const visibleHeight = 2 * distance() * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const step = visibleHeight * PAN_SHARE;
    const move = right.multiplyScalar(x * step).add(up.multiplyScalar(y * step));
    camera.position.add(move);
    controls.target.add(move);
    commit();
  };

  const view = (preset: ViewPreset | readonly [number, number, number], from?: ViewPreset): void => {
    const vector = typeof preset === 'string' ? viewDirection(preset, from) : preset;
    const direction = new THREE.Vector3(...vector).normalize();
    if (options.viewFrom) {
      options.viewFrom(direction);
      renderFn();
      return;
    }
    const offset = direction.multiplyScalar(distance());
    camera.position.copy(controls.target).add(offset);
    commit();
  };

  // The polar angle is clamped short of the poles: at exactly 0 or PI the orbit loses its up vector
  // and the view flips.
  const clampPhi = (phi: number): number => Math.max(0.1, Math.min(Math.PI - 0.1, phi));

  return {
    rotateUp: () =>
      orbit((s, step) => {
        s.phi = clampPhi(s.phi - step);
      }),
    rotateDown: () =>
      orbit((s, step) => {
        s.phi = clampPhi(s.phi + step);
      }),
    rotateLeft: () =>
      orbit((s, step) => {
        s.theta -= step;
      }),
    rotateRight: () =>
      orbit((s, step) => {
        s.theta += step;
      }),
    zoomIn: () => dolly(1 / ZOOM_FACTOR),
    zoomOut: () => dolly(ZOOM_FACTOR),
    panUp: () => pan(0, 1),
    panDown: () => pan(0, -1),
    panLeft: () => pan(-1, 0),
    panRight: () => pan(1, 0),
    reset: () => {
      if (options.viewFrom) options.viewFrom(new THREE.Vector3(...DEFAULT_VIEW_DIRECTION));
      else centerCameraFn();
      renderFn();
    },
    view,
  };
}

/** Every keyboard command of the viewer: the camera operations plus the two the React component handles itself. */
export type ShortcutCommand =
  Exclude<keyof CameraActions, 'view'> | `view:${ViewPreset}` | 'focusArea' | 'fullscreen' | 'callouts';

/** The commands the React component handles itself; the scene's keyboard binding leaves them alone. */
export type ComponentCommand = 'focusArea' | 'fullscreen' | 'callouts';
/** A command that is a camera operation of the scene. */
export type CameraCommand = Exclude<ShortcutCommand, `view:${ViewPreset}` | ComponentCommand>;

const ARROWS: Record<string, 'Up' | 'Down' | 'Left' | 'Right'> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};

/**
 * Letter keys (either case). The view letters keep the #268 mnemonics for a model facing +z (Předek +Z, Bok +X, sHora
 * +Y, Zezadu −Z); Oblast; F as in players; L = popisky (labels) of the areas (#286).
 */
const LETTERS: Record<string, ShortcutCommand> = {
  r: 'reset',
  p: 'view:+z',
  b: 'view:+x',
  h: 'view:+y',
  z: 'view:-z',
  o: 'focusArea',
  f: 'fullscreen',
  l: 'callouts',
};

/** With Shift these letters show the opposite side (VUI: the two axes #268 had no key for). */
const SHIFT_LETTERS: Record<string, ShortcutCommand> = {
  b: 'view:-x',
  h: 'view:-y',
};

/**
 * The one keymap of the viewer (#268): the canvas, the tooltips and the hint under the scene all come from here.
 * `null` for keys held with Ctrl, Meta or Alt (the browser's), for autorepeats of the one-shot letter commands, and
 * for every key the viewer does not use (Tab above all: the canvas must never become a trap). Rotate, zoom and pan
 * repeat while held.
 */
export function shortcutFor(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'> & { repeat?: boolean },
): ShortcutCommand | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const arrow = ARROWS[event.key];
  if (arrow) return event.shiftKey ? `pan${arrow}` : `rotate${arrow}`;
  switch (event.key) {
    case '+':
    case '=':
      return 'zoomIn';
    case '-':
    case '_':
      return 'zoomOut';
    default: {
      // A held letter is one command, not one per autorepeat (a fullscreen toggle storm, a restarted flight).
      if (event.repeat) return null;
      const letter = event.key.toLowerCase();
      return (event.shiftKey ? SHIFT_LETTERS[letter] : undefined) ?? LETTERS[letter] ?? null;
    }
  }
}

/** The key shown in a tooltip, per command. */
export const SHORTCUT_LABELS: Readonly<Record<ShortcutCommand, string>> = {
  rotateUp: '↑',
  rotateDown: '↓',
  rotateLeft: '←',
  rotateRight: '→',
  panUp: 'Shift + ↑',
  panDown: 'Shift + ↓',
  panLeft: 'Shift + ←',
  panRight: 'Shift + →',
  zoomIn: '+',
  zoomOut: '−',
  reset: 'R',
  'view:+z': 'P',
  'view:+x': 'B',
  'view:+y': 'H',
  'view:-z': 'Z',
  'view:-x': 'Shift + B',
  'view:-y': 'Shift + H',
  focusArea: 'O',
  fullscreen: 'F',
  callouts: 'L',
};

/** `aria-keyshortcuts` values (WAI-ARIA key names), per command. */
export const ARIA_SHORTCUTS: Readonly<Record<ShortcutCommand, string>> = {
  rotateUp: 'ArrowUp',
  rotateDown: 'ArrowDown',
  rotateLeft: 'ArrowLeft',
  rotateRight: 'ArrowRight',
  panUp: 'Shift+ArrowUp',
  panDown: 'Shift+ArrowDown',
  panLeft: 'Shift+ArrowLeft',
  panRight: 'Shift+ArrowRight',
  zoomIn: 'Plus',
  zoomOut: 'Minus',
  reset: 'R',
  'view:+z': 'P',
  'view:+x': 'B',
  'view:+y': 'H',
  'view:-z': 'Z',
  'view:-x': 'Shift+B',
  'view:-y': 'Shift+H',
  focusArea: 'O',
  fullscreen: 'F',
  callouts: 'L',
};

/**
 * Binds the keyboard to the camera operations.
 *
 * Arrows turn the model, Shift + arrows pan, plus and minus zoom, R restores the default view and letters (P, B, H, Z,
 * Shift + B, Shift + H) pick the preset views — the same operations the control panel and the view cube offer, so
 * neither route can drift from the other. The area, fullscreen and callouts keys are left to the React component (they are not
 * camera operations of the scene).
 *
 * @param target - the canvas, which must be focusable for any of this to be reachable
 * @param actions - the operations to drive
 * @returns a function that removes the binding
 */
export function bindKeyboardControls(target: HTMLElement, actions: CameraActions): () => void {
  const handler = (event: KeyboardEvent): void => {
    const command = shortcutFor(event);
    // Only once a key has been recognised: otherwise Tab would be swallowed and the canvas would
    // become a trap the user could not leave.
    if (!command || command === 'focusArea' || command === 'fullscreen' || command === 'callouts') return;
    if (command.startsWith('view:')) actions.view(command.slice('view:'.length) as ViewPreset);
    else actions[command as CameraCommand]();
    event.preventDefault();
  };

  target.addEventListener('keydown', handler);
  return () => target.removeEventListener('keydown', handler);
}
