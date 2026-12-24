import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { cameraPosition, easePose, poseFor, type StagePose, type StageShot, type Vec3 } from './stagePose';

/** A point on the model's surface (model space) with the surface normal there: what a stage label is attached to. */
export interface StageAnchor {
  point: Vec3;
  /** Outward normal at `point`; the label is hidden while the point faces away from the camera. */
  normal: Vec3;
  /** Also hide it behind another part of the model (a ray test: not for many anchors on a large mesh). */
  occlude?: boolean | undefined;
}

/** Where an anchor is on the canvas: `x`, `y` as fractions of its width and height (0,0 = top left). */
export interface StageProjection {
  x: number;
  y: number;
  /** In front of the camera, facing it, and not hidden. */
  visible: boolean;
}

/**
 * What the landing page's stage (#295, #611, `StageViewer`) needs from the scene besides the model: a demo, not a tool,
 * so the camera follows the page's shots, and the user may only turn the model (no zoom or pan, which would also take
 * the wheel and the vertical swipe of the page).
 */
export interface StageControl {
  /** Takes the camera over from the orbit controls; call once the model is shown. */
  take(): void;
  /**
   * Flies to `shot` (jumps with `jump`), dropping the visitor's own turn. `anchor` = where its `area` is; without one
   * the area is ignored.
   */
  setShot(shot: StageShot, options?: { jump?: boolean; anchor?: { point: Vec3; normal: Vec3 } | undefined }): void;
  /** The visitor turns the model (radians). */
  turn(dyaw: number, dpitch: number): void;
  project(anchor: StageAnchor): StageProjection;
  /** Where the camera is now, in the model's space. */
  cameraPosition(): [number, number, number];
  /** Called after every drawn frame; returns the unsubscribe function. */
  onFrame(listener: () => void): () => void;
  /** Stops (true) or restarts (false) the render loop, e.g. while the stage is out of view. */
  setPaused(paused: boolean): void;
}

export interface StageDeps {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  canvas: HTMLCanvasElement;
  scene: THREE.Scene;
  getModel: () => THREE.Object3D | null;
  pause: () => void;
  resume: () => void;
}

const OCCLUSION_MS = 120;
/** Ease rate of a flight, per second. */
const FLIGHT_RATE = 4.2;
const SWAY_RADIANS = 0.22;
const SWAY_MS = 2600;

export function createStageControl(deps: StageDeps): {
  control: StageControl;
  beforeRender: () => void;
  frame: () => void;
  dispose: () => void;
} {
  const { camera, controls, canvas } = deps;
  const listeners = new Set<() => void>();
  const raycaster = new THREE.Raycaster();
  const occluded = new WeakMap<StageAnchor, { at: number; value: boolean }>();
  let disposed = false;
  let goal: StagePose | null = null;
  let current: StagePose | null = null;
  let sway = false;
  let swayFrom: number | null = null;
  let last: number | null = null;
  const own = { yaw: 0, pitch: 0 };
  const wanted = { yaw: 0, pitch: 0 };
  const lights: { light: THREE.DirectionalLight; from: THREE.Vector3 }[] = [];

  const world = new THREE.Vector3();
  const toCamera = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const ndc = new THREE.Vector3();

  /** Shape from light: a photo texture under ambient light alone looks flat. The lights turn with the camera. */
  const light = () => {
    for (const child of [...deps.scene.children])
      if ((child as THREE.AmbientLight).isAmbientLight) deps.scene.remove(child);
    deps.scene.add(new THREE.HemisphereLight(0xdcecf8, 0x45606f, 2.6));
    for (const [colour, strength, x, y, z] of [
      [0xfff4e6, 2.4, -5, 7, 9],
      [0x9fd2f5, 2, 7, 2, -7],
    ] as const) {
      const directional = new THREE.DirectionalLight(colour, strength);
      deps.scene.add(directional);
      deps.scene.add(directional.target);
      lights.push({ light: directional, from: new THREE.Vector3(x, y, z) });
    }
  };

  const hidden = (anchor: StageAnchor, model: THREE.Object3D | null): boolean => {
    if (!model) return false;
    const cached = occluded.get(anchor);
    const now = performance.now();
    if (cached && now - cached.at < OCCLUSION_MS) return cached.value;
    // A ray from the camera to just in front of the point: anything hit before it hides the point.
    toCamera.copy(world).sub(camera.position);
    const distance = toCamera.length();
    raycaster.set(camera.position, toCamera.normalize());
    raycaster.far = distance * 0.98;
    const value = raycaster.intersectObject(model, true).length > 0;
    occluded.set(anchor, { at: now, value });
    return value;
  };

  const control: StageControl = {
    take() {
      if (lights.length > 0) return;
      controls.enabled = false;
      controls.enableDamping = false;
      // No distance limits of a model fit: the shots set the distance.
      controls.minDistance = 0;
      controls.maxDistance = Number.POSITIVE_INFINITY;
      // OrbitControls sets `touch-action: none`: a vertical swipe would not scroll the page.
      canvas.style.touchAction = 'pan-y';
      light();
    },
    setShot(shot, { jump = false, anchor } = {}) {
      const model = deps.getModel();
      if (!model) return;
      const box = new THREE.Box3().setFromObject(model);
      goal = poseFor(shot, { min: box.min.toArray(), max: box.max.toArray() }, camera.fov, anchor);
      if (jump || !current) current = goal;
      if (!!shot.sway !== sway) swayFrom = null;
      sway = !!shot.sway;
      wanted.yaw = wanted.pitch = 0;
      if (jump) own.yaw = own.pitch = 0;
    },
    turn(dyaw, dpitch) {
      wanted.yaw += dyaw;
      wanted.pitch = Math.max(-1.3, Math.min(1.3, wanted.pitch + dpitch));
    },
    cameraPosition: () => camera.position.toArray(),
    project(anchor) {
      world.set(...anchor.point);
      toCamera.copy(camera.position).sub(world).normalize();
      normal.set(...anchor.normal).normalize();
      ndc.copy(world).project(camera);
      const inFront = ndc.z < 1 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1;
      const visible = inFront && normal.dot(toCamera) > 0.05 && !(anchor.occlude && hidden(anchor, deps.getModel()));
      return { x: (ndc.x + 1) / 2, y: (1 - ndc.y) / 2, visible };
    },
    onFrame(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setPaused(paused) {
      if (disposed) return;
      if (paused) {
        last = null;
        deps.pause();
      } else deps.resume();
    },
  };
  return {
    control,
    beforeRender: () => {
      if (!goal || !current) return;
      const now = performance.now();
      const seconds = last === null ? 0 : Math.min((now - last) / 1000, 0.05);
      last = now;
      const k = 1 - Math.exp(-seconds * FLIGHT_RATE);
      current = easePose(current, goal, k).pose;
      own.yaw += (wanted.yaw - own.yaw) * Math.min(1, k * 4);
      own.pitch += (wanted.pitch - own.pitch) * Math.min(1, k * 4);
      if (sway) swayFrom ??= now;
      const swing = sway && swayFrom !== null ? Math.sin((now - swayFrom) / SWAY_MS) * SWAY_RADIANS : 0;
      camera.position.set(...cameraPosition(current, own.yaw + swing, own.pitch));
      controls.target.set(...current.target);
      camera.lookAt(controls.target);
      camera.rotateZ(-current.roll);
      const { clientWidth: width, clientHeight: height } = canvas;
      if (width > 0 && height > 0)
        camera.setViewOffset(width, height, (0.5 - current.cx) * width, (0.5 - current.cy) * height, width, height);
      for (const { light: directional, from } of lights) {
        directional.position.copy(from).applyQuaternion(camera.quaternion).add(controls.target);
        directional.target.position.copy(controls.target);
      }
      camera.updateMatrixWorld();
    },
    frame: () => listeners.forEach((listener) => listener()),
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
  };
}
