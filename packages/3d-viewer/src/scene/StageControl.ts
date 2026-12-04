import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** A point on the model's surface (model space) with the surface normal there: what a stage label is attached to. */
export interface StageAnchor {
  point: readonly [number, number, number];
  /** Outward normal at `point`; the label is hidden while the point faces away from the camera. */
  normal: readonly [number, number, number];
}

/** Where an anchor is on the canvas: `x`, `y` as fractions of its width and height (0,0 = top left). */
export interface StageProjection {
  x: number;
  y: number;
  /** In front of the camera, facing it, and not hidden behind another part of the model. */
  visible: boolean;
}

/**
 * What the landing page's stage (#295, `StageViewer`) needs from the scene besides the model: a demo, not a tool, so the
 * user may only turn the model around its vertical axis (no zoom, pan or tilt, which would also swallow the wheel and
 * the vertical swipe of the page), it turns slowly by itself and rests while the user drags.
 */
export interface StageControl {
  /**
   * Puts the camera at `tiltDegrees` above the horizon and `distanceScale` times its fitted distance (smaller = the model
   * fills more of the stage), then keeps it there: only a horizontal drag turns the model. Call once the model is shown
   * and the camera has arrived; the azimuth is kept, so nothing visibly turns.
   */
  lockToHorizontalTurn(view?: { tiltDegrees?: number; distanceScale?: number }): void;
  /** The model turns by itself, one turn in `secondsPerTurn` (`null` = not), resting while dragged and `resumeAfterMs` after. */
  autoRotate(secondsPerTurn: number | null, resumeAfterMs?: number): void;
  project(anchor: StageAnchor): StageProjection;
  /** Called after every drawn frame; returns the unsubscribe function. */
  onFrame(listener: () => void): () => void;
  /** Stops (true) or restarts (false) the render loop, e.g. while the stage is out of view. */
  setPaused(paused: boolean): void;
}

export interface StageDeps {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  canvas: HTMLCanvasElement;
  getModel: () => THREE.Object3D | null;
  pause: () => void;
  resume: () => void;
}

const OCCLUSION_MS = 120;

export function createStageControl(deps: StageDeps): { control: StageControl; frame: () => void; dispose: () => void } {
  const { camera, controls, canvas } = deps;
  const listeners = new Set<() => void>();
  const raycaster = new THREE.Raycaster();
  const occluded = new WeakMap<StageAnchor, { at: number; value: boolean }>();
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  let speed = 0;
  let resumeAfter = 2500;
  let dragging = false;
  let disposed = false;

  const applySpeed = () => {
    // OrbitControls: autoRotateSpeed 2 = one turn in 30 s at 60 fps.
    controls.autoRotate = true;
    controls.autoRotateSpeed = dragging ? 0 : speed;
  };
  const onStart = () => {
    dragging = true;
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = null;
    applySpeed();
  };
  const onEnd = () => {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      dragging = false;
      applySpeed();
    }, resumeAfter);
  };
  controls.addEventListener('start', onStart);
  controls.addEventListener('end', onEnd);

  const world = new THREE.Vector3();
  const toCamera = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const ndc = new THREE.Vector3();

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
    lockToHorizontalTurn(view = {}) {
      controls.enableZoom = false;
      controls.enablePan = false;
      const offset = camera.position.clone().sub(controls.target);
      const spherical = new THREE.Spherical().setFromVector3(offset);
      if (view.tiltDegrees !== undefined) spherical.phi = Math.PI / 2 - THREE.MathUtils.degToRad(view.tiltDegrees);
      if (view.distanceScale !== undefined) spherical.radius *= view.distanceScale;
      camera.position.copy(controls.target).add(offset.setFromSpherical(spherical));
      camera.lookAt(controls.target);
      const polar = spherical.phi;
      controls.minPolarAngle = polar;
      controls.maxPolarAngle = polar;
      // OrbitControls sets `touch-action: none`: a vertical swipe would not scroll the page. Pan-y leaves it to the browser.
      canvas.style.touchAction = 'pan-y';
      controls.update();
    },
    autoRotate(secondsPerTurn, resumeAfterMs = 2500) {
      speed = secondsPerTurn && secondsPerTurn > 0 ? 60 / secondsPerTurn : 0;
      resumeAfter = resumeAfterMs;
      applySpeed();
    },
    project(anchor) {
      world.set(...anchor.point);
      toCamera.copy(camera.position).sub(world).normalize();
      normal.set(...anchor.normal).normalize();
      ndc.copy(world).project(camera);
      const inFront = ndc.z < 1 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1;
      const visible = inFront && normal.dot(toCamera) > 0.05 && !hidden(anchor, deps.getModel());
      return { x: (ndc.x + 1) / 2, y: (1 - ndc.y) / 2, visible };
    },
    onFrame(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setPaused(paused) {
      if (disposed) return;
      if (paused) deps.pause();
      else deps.resume();
    },
  };
  return {
    control,
    frame: () => listeners.forEach((listener) => listener()),
    dispose: () => {
      disposed = true;
      listeners.clear();
      if (resumeTimer) clearTimeout(resumeTimer);
      controls.removeEventListener('start', onStart);
      controls.removeEventListener('end', onEnd);
    },
  };
}
