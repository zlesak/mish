import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { FocusView } from './areaFocus';
import {
  FLIGHT_MS,
  bindKeyboardControls,
  createCameraActions,
  DEFAULT_VIEW_DIRECTION,
  type CameraActions,
} from './CameraActions';
import { orbitPoint } from './orbitPath';
import { SceneSetup } from './SceneSetup';
import type { CameraAnimation, SceneCallbacks } from './types';

/** The user asked the system for less motion: camera moves jump instead of flying (#268). */
export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Wraps every camera operation so it first stops a running flight (#268): the panel and the keyboard interrupt it like
 * a drag does. Generic over the operations, so new ones are covered too.
 */
function interruptible<T extends object>(actions: T, interrupt: () => void): T {
  return Object.fromEntries(
    Object.entries(actions).map(([name, action]) => [
      name,
      typeof action === 'function'
        ? (...args: unknown[]) => {
            interrupt();
            return (action as (...a: unknown[]) => unknown)(...args);
          }
        : action,
    ]),
  ) as T;
}

/** Where the camera is and what it looks at. */
export interface ViewPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

/** What the rig needs from whoever draws the scene. */
export interface CameraRigDeps {
  /** `onCameraTurn` is read at every frame. */
  host: Pick<SceneCallbacks, 'onCameraTurn'>;
  /** The object of the model on screen; `null` without one. */
  model: () => THREE.Object3D | null;
  /** Draws one frame now. */
  render: () => void;
  /** Starts the render loop, unless it runs: a flight needs its frames. */
  start: () => void;
  /** Asks for one frame: a flight begins, the controls have moved the camera, or a lost context is back. */
  frame: () => void;
}

/**
 * The camera of one scene: the orbit controls, the eased flights, the clipping planes and orbit limits that follow the
 * model's size, the camera operations with their keyboard binding, and who has the camera (the user or a computed view).
 * It exists before the camera does: {@link holdView} counts from the start, the rest does nothing until {@link attach}.
 */
export class CameraRig {
  private attached: { camera: THREE.PerspectiveCamera; controls: OrbitControls } | null = null;
  private cameraActions: CameraActions | null = null;
  private keyboardUnbind: (() => void) | null = null;
  private interruptUnbind: (() => void) | null = null;
  /** Bumped by any user camera input, a preset or the default view included: a focus computed before it is kept but no
   * longer flies (#268). */
  private viewGeneration = 0;
  /** {@link viewGeneration} when the last highlight or focus was asked for ({@link holdView}). */
  private requestedView: number | null = null;
  /** How the running flight moves: straight (model load, area) or around the target (preset and default views, #268). */
  private flightPath: 'line' | 'orbit' = 'line';
  /** The camera orientation last reported through `onCameraTurn` (VUI); `null` = none yet. */
  private reportedTurn: THREE.Quaternion | null = null;
  /** `performance.now()` of the previous frame; `null` at the start and after a pause (no delta for the first frame). */
  private lastFrameAt: number | null = null;

  private readonly flight: CameraAnimation = {
    active: false,
    start: null,
    duration: FLIGHT_MS,
    startPos: null,
    targetPos: null,
    controlsStartTarget: null,
    controlsTargetTarget: null,
    onArrive: null,
  };

  constructor(private readonly deps: CameraRigDeps) {}

  get camera(): THREE.PerspectiveCamera | null {
    return this.attached?.camera ?? null;
  }

  get controls(): OrbitControls | null {
    return this.attached?.controls ?? null;
  }

  /**
   * The camera operations (the panel buttons and the keyboard drive the same ones); `null` before {@link attach} and
   * after {@link unbind}.
   */
  get actions(): CameraActions | null {
    return this.cameraActions;
  }

  /** A flight is running. */
  get flying(): boolean {
    return this.flight.active;
  }

  /**
   * Takes over the camera and its controls and binds the input on `canvas`: the keyboard drives the camera operations,
   * and a press, drag or wheel stops a flight.
   */
  attach(camera: THREE.PerspectiveCamera, controls: OrbitControls, canvas: HTMLCanvasElement): void {
    this.attached = { camera, controls };
    this.cameraActions = interruptible(
      createCameraActions(
        controls,
        camera,
        () => this.deps.render(),
        () => undefined, // the default view without `viewFrom`, which is always given here
        { getModelRadius: () => this.modelRadius(), viewFrom: (direction) => this.viewFrom(direction) },
      ),
      () => this.userTakesCamera(),
    );
    this.keyboardUnbind?.();
    this.keyboardUnbind = bindKeyboardControls(canvas, this.cameraActions);
    this.bindFlightInterrupts(canvas, controls);
  }

  /** Removes the listeners of {@link attach}; the camera stays where it is. */
  unbind(): void {
    this.keyboardUnbind?.();
    this.keyboardUnbind = null;
    this.interruptUnbind?.();
    this.interruptUnbind = null;
    this.cameraActions = null;
  }

  /**
   * A press, drag or wheel on the scene stops a running camera flight and a pending area focus flight (#268): the user
   * takes over where the camera is. Orbit controls report the start of their own gestures too (`start`).
   */
  private bindFlightInterrupts(canvas: HTMLCanvasElement, orbit: OrbitControls): void {
    this.interruptUnbind?.();
    const interrupt = () => this.userTakesCamera();
    const controls = orbit as unknown as Partial<Pick<OrbitControls, 'addEventListener' | 'removeEventListener'>>;
    canvas.addEventListener('pointerdown', interrupt);
    canvas.addEventListener('wheel', interrupt, { passive: true });
    controls.addEventListener?.('start', interrupt);
    const moved = () => this.deps.frame();
    // The controls send `change` only for a move of some size, too coarse deep in. A captured pointer drags the scene.
    const dragged = (event: PointerEvent) => canvas.hasPointerCapture(event.pointerId) && moved();
    canvas.addEventListener('pointermove', dragged);
    controls.addEventListener?.('change', moved);
    canvas.addEventListener('webglcontextrestored', moved);
    this.interruptUnbind = () => {
      canvas.removeEventListener('pointerdown', interrupt);
      canvas.removeEventListener('pointermove', dragged);
      canvas.removeEventListener('wheel', interrupt);
      controls.removeEventListener?.('start', interrupt);
      controls.removeEventListener?.('change', moved);
      canvas.removeEventListener('webglcontextrestored', moved);
    };
  }

  /** The view now; `null` before {@link attach}. */
  getView(): ViewPose | null {
    if (!this.attached) return null;
    const { camera, controls } = this.attached;
    return { position: camera.position.clone(), target: controls.target.clone() };
  }

  /** Looks from `view` at once, ending a running flight. It is not the user's camera input. */
  setView({ position, target }: ViewPose): void {
    if (!this.attached) return;
    this.cancelFlight();
    this.attached.camera.position.copy(position);
    this.attached.controls.target.copy(target);
    this.deps.frame();
  }

  /**
   * First half of a frame: the running flight (eased, cubic in-out), then the orbit controls.
   *
   * @returns whether the controls moved the camera: a damped turn has more to give. It ends: the rest shrinks by the
   *   damping factor with every frame.
   */
  step(): boolean {
    const anim = this.flight;
    if (anim.active && this.attached && anim.startPos && anim.targetPos) {
      const { camera, controls } = this.attached;
      const progress = Math.min((Date.now() - (anim.start ?? 0)) / anim.duration, 1);
      const t = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
      if (this.flightPath === 'orbit' && anim.controlsStartTarget && anim.controlsTargetTarget) {
        const { startPos, targetPos, controlsStartTarget: startTarget, controlsTargetTarget: endTarget } = anim;
        orbitPoint({ startPos, targetPos, startTarget, endTarget }, t, camera.position, controls.target);
      } else {
        camera.position.lerpVectors(anim.startPos, anim.targetPos, t);
        if (anim.controlsStartTarget && anim.controlsTargetTarget) {
          controls.target.lerpVectors(anim.controlsStartTarget, anim.controlsTargetTarget, t);
        }
      }
      if (progress >= 1) {
        anim.active = false;
        const arrive = anim.onArrive;
        anim.onArrive = null;
        arrive?.();
      }
    }
    if (!this.attached) return false;
    const { camera, controls } = this.attached;
    const from = camera.position.clone();
    controls.update(this.frameDelta());
    this.keepModelInView();
    // Much finer than the controls' own `change`, which stops while a visible jump is still to come.
    return from.distanceTo(camera.position) > from.distanceTo(controls.target) * 1e-6;
  }

  /**
   * #1001: what the camera looks at stays within the model's box, however far it is panned or zoomed towards the
   * pointer, so the model cannot be lost from the window. The camera moves with it: the view does not turn.
   */
  private keepModelInView(): void {
    const { controls, camera } = this.attached!;
    const model = this.deps.model();
    if (this.flight.active || !controls.enabled || !model) return;
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty() || box.containsPoint(controls.target)) return;
    const back = box.clampPoint(controls.target, new THREE.Vector3()).sub(controls.target);
    controls.target.add(back);
    camera.position.add(back);
  }

  /** Second half of a frame, once nothing moves the camera any more: its turn is reported and the clipping follows. */
  follow(): void {
    this.reportCameraTurn();
    this.updateDynamicCameraClipping();
  }

  /** The render loop stopped: the next frame has no delta. */
  pause(): void {
    this.lastFrameAt = null;
  }

  /**
   * Seconds since the previous frame (at most 0.1, so a stalled tab does not jump), for the controls' self-rotation: it
   * is then a rate per second on a 60 and a 120 Hz display alike (#295). `undefined` for the first frame.
   */
  private frameDelta(): number | undefined {
    const now = performance.now();
    const previous = this.lastFrameAt;
    this.lastFrameAt = now;
    return previous === null ? undefined : Math.min((now - previous) / 1000, 0.1);
  }

  /** Tells the host the camera's orientation (the view cube, VUI) when it changed since the last report. */
  private reportCameraTurn(): void {
    const report = this.deps.host.onCameraTurn;
    if (!report || !this.attached) return;
    const turn = this.attached.camera.quaternion;
    if (this.reportedTurn?.equals(turn)) return;
    (this.reportedTurn ??= new THREE.Quaternion()).copy(turn);
    report([turn.x, turn.y, turn.z, turn.w]);
  }

  /**
   * Eased flight of the camera and the orbit target, straight (`line`: model load, area) or around the target (`orbit`:
   * preset and default views, #268). With `prefers-reduced-motion` the camera jumps there at once. A press, wheel or
   * camera operation by the user stops the flight.
   */
  flyTo(
    targetPos: THREE.Vector3,
    targetCenter: THREE.Vector3,
    onArrive?: () => void,
    path: 'line' | 'orbit' = 'line',
  ): void {
    if (!this.attached) return;
    const { camera, controls } = this.attached;
    if (prefersReducedMotion()) {
      Object.assign(this.flight, { active: false, onArrive: null });
      camera.position.copy(targetPos);
      controls.target.copy(targetCenter);
      controls.update();
      this.deps.render();
      onArrive?.();
      return;
    }
    this.flightPath = path;
    Object.assign(this.flight, {
      startPos: camera.position.clone(),
      targetPos: targetPos.clone(),
      controlsStartTarget: controls.target.clone(),
      controlsTargetTarget: targetCenter.clone(),
      start: Date.now(),
      active: true,
      onArrive: onArrive ?? null,
    });
    // The loop may be at rest: the focus of a highlight comes after its picture.
    this.deps.frame();
  }

  /**
   * The user moves the camera (a panel button, a key, a press, the wheel or an orbit gesture, #268): a running flight
   * stops where it is, and an area focus still being computed is kept for "Zaměřit oblast" but no longer flies over
   * what the user is doing.
   */
  private userTakesCamera(): void {
    this.cancelFlight();
    this.viewGeneration++;
  }

  /**
   * A highlight or "Zaměřit oblast" is asked for now, and may run only later (behind the model's download, or an area
   * focus still being computed): camera input from here on wins over its flight (#615).
   *
   * @returns whether the user has left the camera alone since
   */
  holdView(): () => boolean {
    const view = (this.requestedView = this.viewGeneration);
    return () => view === this.viewGeneration;
  }

  /** Whether the user has left the camera alone since now; unlike {@link holdView} it asks for nothing. */
  watchUser(): () => boolean {
    const view = this.viewGeneration;
    return () => view === this.viewGeneration;
  }

  /**
   * Like {@link holdView}, counted from the last request made through it, or from now without one.
   *
   * @returns whether the user has left the camera alone since
   */
  sinceRequest(): () => boolean {
    const view = this.requestedView ?? this.viewGeneration;
    return () => view === this.viewGeneration;
  }

  /** Stops a running camera flight where it is. */
  private cancelFlight(): void {
    this.flight.active = false;
    this.flight.onArrive = null;
  }

  /** What an area focus is computed for (field of view, aspect, orbit limits); `null` before {@link attach}. */
  focusView(): FocusView | null {
    if (!this.attached) return null;
    const { camera, controls } = this.attached;
    return {
      fovY: THREE.MathUtils.degToRad(camera.fov),
      aspect: camera.aspect || 1,
      minDistance: controls.minDistance ?? 0,
      maxDistance: controls.maxDistance ?? Number.POSITIVE_INFINITY,
      // The view on screen is kept where it shows the area, then the default one.
      preferred: [camera.position.clone().sub(controls.target).normalize().toArray(), [...DEFAULT_VIEW_DIRECTION]],
    };
  }

  /** Radius of the current model's bounding sphere (#268: camera steps scale with it); `null` without a model. */
  private modelRadius(): number | null {
    const loader = this.deps.model();
    if (!loader) return null;
    const box = new THREE.Box3().setFromObject(loader);
    return box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere()).radius;
  }

  /** Flies so `model` fills the view with `margin`. */
  fit(model: THREE.Object3D, margin = 1.2): void {
    this.flyToFit(model, margin, this.heading());
  }

  /**
   * A model put into the scene (a new one, or one kept in memory) stands in its middle and at the fitted distance at once: with no flight, a key or a
   * press as it arrives cannot leave the camera turning around another point or standing too close (#835).
   */
  place(model: THREE.Object3D, margin = 1.2): void {
    if (!this.attached) return;
    const { camera, controls } = this.attached;
    // What a damped turn or pan has still to give is given now: later it would move the new model off the middle.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    const { center, targetPos, radius } = this.framing(model, margin, this.heading());
    this.cancelFlight();
    camera.position.copy(targetPos);
    controls.target.copy(center);
    this.applyCameraFitConstraints(center, radius, targetPos.distanceTo(center));
    controls.update();
    this.deps.frame();
    this.deps.start();
  }

  /** The direction a running flight is heading to (#615), else a point on its way would stay; else the one now. */
  private heading(): THREE.Vector3 | undefined {
    const flight = this.flight;
    return flight.active ? flight.targetPos!.clone().sub(flight.controlsTargetTarget!) : undefined;
  }

  /** Where the camera sees the whole of `model` from `direction` (without one: from where it is). */
  private framing(model: THREE.Object3D, margin: number, direction: THREE.Vector3 | undefined) {
    const { camera, controls } = this.attached!;
    const box = new THREE.Box3().setFromObject(model);
    return SceneSetup.fitCameraToBox(camera, controls, box, margin, direction);
  }

  /** A preset view (#268): the whole current model seen from `direction`, flown to like the default view. */
  private viewFrom(direction: THREE.Vector3, margin = 1.2): void {
    const loader = this.deps.model();
    if (loader) this.flyToFit(loader, margin, direction, 'orbit');
  }

  /** Flies to where `model` fills the view, seen from `direction` (without one: from where the camera is). */
  private flyToFit(
    model: THREE.Object3D,
    margin: number,
    direction: THREE.Vector3 | undefined,
    path?: 'line' | 'orbit',
  ): void {
    if (!this.attached) return;
    const { center, targetPos, radius } = this.framing(model, margin, direction);
    this.applyCameraFitConstraints(center, radius, targetPos.distanceTo(center));
    this.flyTo(targetPos, center, undefined, path);
    this.deps.start();
  }

  /** The default view asked for by the app, not by the user (#615): it does not count as camera input. */
  showDefaultView(): void {
    this.viewFrom(new THREE.Vector3(...DEFAULT_VIEW_DIRECTION));
  }

  /** Keeps clipping planes and orbit limits proportional to the model size (tiny and huge models alike). */
  private applyCameraFitConstraints(center: THREE.Vector3, radius: number, targetDistance: number): void {
    if (!this.attached) return;
    const { camera, controls } = this.attached;
    const safeRadius = Math.max(radius, 0.01);
    const safeDistance = Math.max(targetDistance, camera.position.distanceTo(center), safeRadius);
    controls.minDistance = Math.max(0.001, safeRadius * 0.01);
    controls.maxDistance = Math.max(controls.minDistance + 1, safeRadius * 20, safeDistance * 6);
    const near = Math.max(0.0001, Math.min(safeRadius * 0.05, safeDistance / 100));
    camera.near = near;
    camera.far = Math.max(near + 10, safeDistance + safeRadius * 20);
    camera.updateProjectionMatrix();
  }

  /** Keeps clipping planes stable while the user zooms very close. */
  private updateDynamicCameraClipping(): void {
    if (!this.attached) return;
    const { camera, controls } = this.attached;
    const size = this.modelRadius();
    if (size === null) return;
    const radius = Math.max(size, 0.0001);
    const distance = Math.max(camera.position.distanceTo(controls.target), 0.0001);
    const near = Math.max(0.00005, Math.min(radius * 0.05, distance / 80));
    const far = Math.max(near + 10, distance + radius * 30);
    if (Math.abs(camera.near - near) > 1e-6 || Math.abs(camera.far - far) > 1e-3) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
  }
}
