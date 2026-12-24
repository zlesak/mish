import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { AreaAnchor } from './areaAnchors';
import { focusDistance, type AreaFocus, type FocusView } from './areaFocus';
import type { AreaIdLayer, AreaIdPass } from './AreaIdPass';
import type { CalloutFrame, CalloutTracker } from './CalloutTracker';
import {
  FLIGHT_MS,
  bindKeyboardControls,
  createCameraActions,
  DEFAULT_VIEW_DIRECTION,
  type CameraActions,
} from './CameraActions';
import { DisposalManager } from './DisposalManager';
import { linkSignals } from './download';
import { EventManager } from './EventManager';
import { Model } from './Model';
import { ModelManager } from './ModelManager';
import { orbitPoint } from './orbitPath';
import { SceneSetup } from './SceneSetup';
import { createStageControl, type StageControl } from './StageControl';
import { createMaskWorker, TextureManager } from './TextureManager';
import type {
  AreaFocusInfo,
  AuthHeaders,
  BackgroundSpec,
  CameraAnimation,
  HighlightBase,
  ModelSwitchResult,
  PartsTextureMode,
  ProgressCallback,
  SceneCallbacks,
} from './types';

/** Performance mark set when a model's first frame is drawn (#20; read by perf tests and RUM). */
export const MODEL_RENDERED_MARK = 'mish:model-rendered';
/**
 * performance mark after an area highlight was drawn on the main texture (detail: model, mask texture, colour). The
 * release e2e waits for it: the button state and the status line change even when the worker fails (BUG 1 of the
 * real-model validation), the highlight itself only shows here and on the canvas.
 */
export const AREA_HIGHLIGHTED_MARK = 'mish:area-highlighted';
/**
 * performance mark when the camera has arrived at a highlighted area (#268; detail: model, texture, colour, whether it
 * is occluded and how much). Not set when the user interrupts the flight.
 */
export const AREA_FOCUSED_MARK = 'mish:area-focused';

/** The user asked the system for less motion: camera moves jump instead of flying (#268). */
export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The last computed area focus, with the highlight it belongs to. */
export interface LastFocus {
  modelId: string;
  textureId: string;
  color: string;
  focus: AreaFocus;
}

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

/**
 * One Three.js scene (ported from the old `ThreeJSScene.ts`, the orchestrator of the managers). Vaadin is gone: the
 * host passes {@link SceneCallbacks} instead of `$server`, the camera panel is a React component driving
 * {@link getCameraActions}. Every download runs with the scene's `AbortSignal` (aborted by {@link dispose}, leaving
 * the page) combined with the signal of its own operation, so a cancel or a removal aborts only that operation.
 *
 * Operations are not serialised here; `ViewerController` runs them one after another per scene.
 */
export class ThreeJSScene {
  private camera: THREE.PerspectiveCamera | null = null;
  private scene: THREE.Scene | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private controls: OrbitControls | null = null;
  private ambientLight: THREE.AmbientLight | null = null;

  private modelManager = new ModelManager(null);
  private textureManager = new TextureManager();
  private eventManager: EventManager | null = null;
  private disposalManager = new DisposalManager();
  /** Area callouts (#286): the tracker exists while a host asked for them, for the anchors of one model. */
  private callouts: {
    tracker: CalloutTracker;
    modelId: string;
    anchors: readonly AreaAnchor[];
    applied: readonly AreaAnchor[] | null;
    /** The area-ID pass (#453), made on first use; `null` also when there is nothing to draw it with. */
    pass: AreaIdPass | null;
  } | null = null;
  private calloutSelected: string | null = null;
  /**
   * The callouts' code (#453: the tracker and the area-ID pass, ./calloutRuntime.ts), loaded only once callouts are
   * asked for: a scene without them (quizzes, the plain viewer) does not download it. The load starts with the anchors'
   * computation, so it is there by the time they are.
   */
  private calloutCode: Promise<typeof import('./calloutRuntime') | null> | null = null;
  /** Counts {@link setCallouts} / {@link clearCallouts}: a tracking whose code arrives after a newer call is dropped. */
  private calloutTicket = 0;

  private loadCalloutCode(): Promise<typeof import('./calloutRuntime') | null> {
    this.calloutCode ??= import('./calloutRuntime').catch((error: unknown) => {
      // (offline, a new release replaced the chunk) No callouts this time; the next request tries again.
      console.warn('Area callouts: their code could not be loaded:', error);
      this.calloutCode = null;
      return null;
    });
    return this.calloutCode;
  }

  /** #455: how an areas texture is shown; `over-main` blends it over the main texture in the shader. */
  private partsMode: PartsTextureMode = 'as-is';
  /** The blend (./partsBlend.ts), made when `over-main` is first asked for; `null` before. */
  private partsBlend: import('./partsBlend').PartsBlend | null = null;
  /** Loads the blend's code (a chunk of its own); replaceable in tests. */
  private importPartsBlend = () => import('./partsBlend');

  private animationId: number | null = null;
  private isAnimating = false;
  private lastSelectedTextureId: string | null = null;
  private actionQueue: string[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private windowResizeHandler: (() => void) | null = null;
  private keyboardUnbind: (() => void) | null = null;
  private cameraActions: CameraActions | null = null;
  private interruptUnbind: (() => void) | null = null;
  private lastFocus: LastFocus | null = null;
  /** Bumped by every highlight and texture switch: a focus computed for an older one never flies (DEVCR-268 m1). */
  private focusGeneration = 0;
  private pendingAreaFocus: Promise<void> = Promise.resolve();
  /** Bumped by any user camera input and by a preset or the default view: a focus computed before it is kept but no
   * longer flies (#268). */
  private viewGeneration = 0;
  /** {@link viewGeneration} when the last highlight or focus was asked for ({@link holdView}). */
  private requestedView: number | null = null;
  /** How the running flight moves: straight (model load, area) or around the target (preset and default views, #268). */
  private flightPath: 'line' | 'orbit' = 'line';
  /** The camera orientation last reported through `onCameraTurn` (VUI); `null` = none yet. */
  private reportedTurn: THREE.Quaternion | null = null;
  private abort = new AbortController();
  private disposed = false;
  private stage: ReturnType<typeof createStageControl> | null = null;
  /** `performance.now()` of the previous frame; `null` at the start and after a pause (no delta for the first frame). */
  private lastFrameAt: number | null = null;

  private cameraAnimation: CameraAnimation = {
    active: false,
    start: null,
    duration: FLIGHT_MS,
    startPos: null,
    targetPos: null,
    controlsStartTarget: null,
    controlsTargetTarget: null,
    onArrive: null,
  };

  private currentBackgroundSpec: BackgroundSpec | null = null;
  private pendingBackgroundSpec: BackgroundSpec | null = null;

  constructor(private readonly callbacks: SceneCallbacks = {}) {
    this.modelManager.quiet = !!callbacks.quietErrors;
    this.textureManager.quiet = !!callbacks.quietErrors;
  }

  /**
   * Creates camera, scene, renderer, light and controls on `canvas`, binds resize, click (area pick) and the keyboard
   * (arrows turn, Shift + arrows pan, + and − zoom, R the default view, letters the preset views) and starts the render
   * loop. Models may be registered before.
   */
  async init(canvas: HTMLCanvasElement): Promise<void> {
    if (this.disposed) return;
    await this.runWithAction('init', async () => {
      // (#528) The host's `onBusyChange` above may have disposed the scene.
      if (this.disposed) return;
      this.camera = SceneSetup.createCamera();
      this.scene = SceneSetup.createScene();
      this.renderer = SceneSetup.createRenderer(canvas);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.ambientLight = SceneSetup.createAmbientLight();
      this.scene.add(this.ambientLight);
      this.controls = SceneSetup.createControls(this.camera, this.renderer.domElement);
      this.modelManager.setScene(this.scene);

      this.eventManager = new EventManager(this.camera, this.scene, this.renderer, canvas, this.callbacks.onAreaPicked);
      const resizeHandler = this.eventManager.createResizeHandler(() => this.render());
      if (this.windowResizeHandler) window.removeEventListener('resize', this.windowResizeHandler);
      this.windowResizeHandler = resizeHandler;
      window.addEventListener('resize', resizeHandler);
      this.resizeObserver = this.eventManager.registerResizeObserver(resizeHandler);

      this.cameraActions = interruptible(
        createCameraActions(
          this.controls,
          this.camera,
          () => this.render(),
          () => {
            const model = this.modelManager.getCurrentModel();
            if (model) void this.fitCameraToModel(model.id);
          },
          { getModelRadius: () => this.modelRadius(), viewFrom: (direction) => this.viewModelFrom(direction) },
        ),
        () => this.userTakesCamera(),
      );
      this.keyboardUnbind?.();
      this.keyboardUnbind = bindKeyboardControls(canvas, this.cameraActions);
      this.bindFlightInterrupts(canvas);

      // Not awaited (#528): a pause here would let a dispose in; only a host callback can, and that is checked.
      if (this.pendingBackgroundSpec) void this.setBackground(this.pendingBackgroundSpec);

      resizeHandler();
      this.startAnimation();
      if (this.disposed) return; // by the first frame's `onCameraTurn`
      this.eventManager.registerClickHandler(
        () => this.modelManager.getCurrentModel(),
        () => this.lastSelectedTextureId,
        () => this.callbacks.getPickAreas?.() ?? [],
      );
    });
  }

  /**
   * A press, drag or wheel on the scene stops a running camera flight and a pending area focus flight (#268): the user
   * takes over where the camera is. Orbit controls report the start of their own gestures too (`start`).
   */
  private bindFlightInterrupts(canvas: HTMLCanvasElement): void {
    this.interruptUnbind?.();
    const interrupt = () => this.userTakesCamera();
    const controls = this.controls as unknown as Partial<
      Pick<OrbitControls, 'addEventListener' | 'removeEventListener'>
    >;
    canvas.addEventListener('pointerdown', interrupt);
    canvas.addEventListener('wheel', interrupt, { passive: true });
    controls?.addEventListener?.('start', interrupt);
    this.interruptUnbind = () => {
      canvas.removeEventListener('pointerdown', interrupt);
      canvas.removeEventListener('wheel', interrupt);
      controls?.removeEventListener?.('start', interrupt);
    };
  }

  /** The camera operations (the panel buttons and the keyboard drive the same ones). */
  getCameraActions(): CameraActions | null {
    return this.cameraActions;
  }

  /**
   * The extra controls of the landing page's stage (#295): horizontal turn only, self-rotation, anchors projected onto
   * the canvas. `null` before {@link init}. Nothing else uses it, so the viewer behaves as before everywhere else.
   */
  getStage(): StageControl | null {
    if (!this.camera || !this.controls || !this.renderer || !this.scene) return null;
    this.stage ??= createStageControl({
      camera: this.camera,
      controls: this.controls,
      canvas: this.renderer.domElement,
      scene: this.scene,
      getModel: () => this.modelManager.getCurrentModel()?.modelLoader ?? null,
      pause: () => this.stopAnimation(),
      resume: () => this.startAnimation(),
    });
    return this.stage.control;
  }

  /** The view now (#720: what a new scene takes over after a lost context); `null` before {@link init}. */
  getView(): ViewPose | null {
    if (!this.camera || !this.controls) return null;
    return { position: this.camera.position.clone(), target: this.controls.target.clone() };
  }

  /**
   * Looks from `view` at once, ending a running flight. It is not the user's camera input: a view asked for meanwhile
   * ("the whole model", #724) still comes after it.
   */
  setView({ position, target }: ViewPose): void {
    if (!this.camera || !this.controls) return;
    this.cancelCameraAnimation();
    this.camera.position.copy(position);
    this.controls.target.copy(target);
  }

  /** Signal of the scene (aborted by {@link dispose}). */
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  private render = (): void => {
    // Nothing is drawn after a dispose (#577): it has freed the geometries of what is still in the scene.
    if (!this.disposed && this.renderer && this.scene && this.camera) this.renderer.render(this.scene, this.camera);
  };

  private waitForNextFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  private async waitForSceneSettle(maxWaitMs = 2500): Promise<void> {
    const start = Date.now();
    while (this.cameraAnimation.active && Date.now() - start < maxWaitMs) await this.waitForNextFrame();
    await this.waitForNextFrame();
    await this.waitForNextFrame();
  }

  /** Render loop: eased camera animation (cubic in-out), orbit controls, dynamic clipping. */
  private animate = (): void => {
    if (!this.isAnimating) return;
    const anim = this.cameraAnimation;
    if (anim.active && this.camera && this.controls && anim.startPos && anim.targetPos) {
      const progress = Math.min((Date.now() - (anim.start ?? 0)) / anim.duration, 1);
      const t = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
      if (this.flightPath === 'orbit' && anim.controlsStartTarget && anim.controlsTargetTarget) {
        const { startPos, targetPos, controlsStartTarget: startTarget, controlsTargetTarget: endTarget } = anim;
        orbitPoint({ startPos, targetPos, startTarget, endTarget }, t, this.camera.position, this.controls.target);
      } else {
        this.camera.position.lerpVectors(anim.startPos, anim.targetPos, t);
        if (anim.controlsStartTarget && anim.controlsTargetTarget) {
          this.controls.target.lerpVectors(anim.controlsStartTarget, anim.controlsTargetTarget, t);
        }
      }
      if (progress >= 1) {
        anim.active = false;
        const arrive = anim.onArrive;
        anim.onArrive = null;
        arrive?.();
      }
    }
    this.controls?.update(this.frameDelta());
    this.stage?.beforeRender();
    this.reportCameraTurn();
    this.updateDynamicCameraClipping();
    this.updateCallouts();
    this.render();
    this.stage?.frame();
    this.animationId = requestAnimationFrame(this.animate);
  };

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
    const report = this.callbacks.onCameraTurn;
    if (!report || !this.camera) return;
    const turn = this.camera.quaternion;
    if (this.reportedTurn?.equals(turn)) return;
    (this.reportedTurn ??= new THREE.Quaternion()).copy(turn);
    report([turn.x, turn.y, turn.z, turn.w]);
  }

  /** The callouts follow the camera (#286); they are shown only while their model is the one on screen. */
  private updateCallouts(): void {
    const callouts = this.callouts;
    if (!callouts) return;
    const active = this.modelManager.getCurrentModel()?.id === callouts.modelId;
    const wanted = active ? callouts.anchors : null;
    if (wanted !== callouts.applied) {
      callouts.applied = wanted;
      callouts.tracker.setAnchors(wanted);
    }
    callouts.tracker.update();
  }

  /**
   * The anchors of the area callouts of one texture (#286), computed in a worker and cached per model and texture.
   * `null`: the model or texture is not there (yet), it failed or was cancelled. `signal` cancels the computation.
   */
  async computeAreaAnchors(
    modelId: string,
    textureId: string,
    areas: readonly { key: string; color: string }[],
    signal?: AbortSignal,
  ): Promise<AreaAnchor[] | null> {
    const model = this.modelManager.findModel(modelId);
    if (!model || this.disposed) return null;
    // The anchors are asked for only by the callouts: their code loads meanwhile.
    void this.loadCalloutCode();
    return this.withSignal(signal, (linked) =>
      this.textureManager.computeAreaAnchors(
        model,
        textureId,
        areas.map((area) => ({ key: area.key, color: this.textureManager.hexToRgb(area.color) })),
        linked,
      ),
    );
  }

  /**
   * Starts tracking the callouts of `modelId` (#286): every frame in which the camera or the canvas changed, `onFrame`
   * gets the visible dots in canvas pixels (see {@link CalloutTracker}). Replaces a previous tracking. Resolves once the
   * tracking runs (its code is loaded on demand, #453); a newer call, {@link clearCallouts} or dispose meanwhile wins.
   */
  async setCallouts(
    modelId: string,
    anchors: readonly AreaAnchor[],
    onFrame: (frame: CalloutFrame) => void,
  ): Promise<void> {
    const camera = this.camera;
    const renderer = this.renderer;
    if (!camera || !renderer || this.disposed) return;
    const ticket = ++this.calloutTicket;
    const code = await this.loadCalloutCode();
    if (!code || ticket !== this.calloutTicket || this.disposed) return;
    const size = () => ({ width: renderer.domElement.clientWidth, height: renderer.domElement.clientHeight });
    const tracker = new code.CalloutTracker(
      {
        camera,
        size,
        visible: async () => {
          const record = this.callouts;
          const model = this.modelManager.getCurrentModel();
          const root = model?.modelLoader;
          if (!record || !root || model.id !== record.modelId) return null;
          if (!record.pass) {
            const layers = this.areaIdLayers(model, record.anchors);
            if (!layers.length) return null;
            record.pass = new code.AreaIdPass(renderer);
            record.pass.setLayers(layers);
          }
          const result = await record.pass.run(camera, root, size());
          // The selected area keeps its label while it shows at all, a sliver or not.
          return result ? code.visibleAreas(result, undefined, this.calloutSelected) : null;
        },
      },
      onFrame,
    );
    tracker.setSelected(this.calloutSelected);
    this.callouts?.tracker.cancel();
    this.callouts?.pass?.dispose();
    this.callouts = { tracker, modelId, anchors, applied: null, pass: null };
    this.startAnimation();
  }

  /** The textures of the anchors with their area-index images (#453): the layers of the area-ID pass. */
  private areaIdLayers(model: Model, anchors: readonly AreaAnchor[]): AreaIdLayer[] {
    const textures = [...new Set(anchors.flatMap((anchor) => (anchor.texture ? [anchor.texture] : [])))];
    const sampling = model.uvSampling();
    return textures.flatMap((texture) => {
      const index = this.textureManager.areaIndex(model, texture);
      return index ? [{ index, sampling }] : [];
    });
  }

  /** Stops the callouts: the last frame is empty. */
  clearCallouts(): void {
    this.calloutTicket++;
    const callouts = this.callouts;
    if (!callouts) return;
    callouts.tracker.setAnchors(null);
    callouts.tracker.update();
    callouts.tracker.cancel();
    callouts.pass?.dispose();
    this.callouts = null;
  }

  /** The selected area has priority among the callouts (#286). */
  setCalloutSelected(key: string | null): void {
    this.calloutSelected = key;
    this.callouts?.tracker.setSelected(key);
  }

  private startAnimation(): void {
    if (this.isAnimating) return;
    this.isAnimating = true;
    this.animate();
  }

  private stopAnimation(): void {
    this.isAnimating = false;
    this.lastFrameAt = null;
    if (this.animationId !== null) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
    this.renderer?.setAnimationLoop(null);
  }

  /**
   * Flies the camera to a highlighted area (#268): to `focus.position`, looking at `focus.target` on the area's surface
   * (computed in the mask worker). Remembered for {@link focusArea}; the host hears what hides the area, if anything.
   */
  private animateCameraToMask(focus: AreaFocus, key: Omit<LastFocus, 'focus'>, position?: THREE.Vector3): void {
    if (this.disposed || !this.camera || !this.controls) return;
    this.lastFocus = { ...key, focus };
    const target = new THREE.Vector3(...focus.target);
    const destination = position ?? new THREE.Vector3(...focus.position);
    const info: AreaFocusInfo = {
      ...key,
      occluded: focus.occluded,
      occlusion: focus.occlusion,
      occluders: [...focus.occluders],
    };
    this.startCameraAnimation(destination, target, () => {
      if (this.disposed) return;
      performance.mark(AREA_FOCUSED_MARK, {
        detail: { ...key, occluded: focus.occluded, occlusion: focus.occlusion, occluders: focus.occluders.length },
      });
    });
    this.callbacks.onAreaFocus?.(info);
  }

  /**
   * Eased flight of the camera and the orbit target, straight (`line`: model load, area) or around the target (`orbit`:
   * preset and default views, #268). With `prefers-reduced-motion` the camera jumps there at once. A press, wheel or
   * camera operation by the user stops the flight ({@link cancelCameraAnimation}).
   */
  private startCameraAnimation(
    targetPos: THREE.Vector3,
    targetCenter: THREE.Vector3,
    onArrive?: () => void,
    path: 'line' | 'orbit' = 'line',
  ): void {
    if (!this.camera || !this.controls) return;
    if (prefersReducedMotion()) {
      Object.assign(this.cameraAnimation, { active: false, onArrive: null });
      this.camera.position.copy(targetPos);
      this.controls.target.copy(targetCenter);
      this.controls.update();
      this.render();
      onArrive?.();
      return;
    }
    this.flightPath = path;
    Object.assign(this.cameraAnimation, {
      startPos: this.camera.position.clone(),
      targetPos: targetPos.clone(),
      controlsStartTarget: this.controls.target.clone(),
      controlsTargetTarget: targetCenter.clone(),
      start: Date.now(),
      active: true,
      onArrive: onArrive ?? null,
    });
  }

  /**
   * The user moves the camera (a panel button, a key, a press, the wheel or an orbit gesture, #268): a running flight
   * stops where it is, and an area focus still being computed is kept for "Zaměřit oblast" but no longer flies over
   * what the user is doing.
   */
  private userTakesCamera(): void {
    this.cancelCameraAnimation();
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

  /** Stops a running camera flight where it is (the user took over). */
  private cancelCameraAnimation(): void {
    this.cameraAnimation.active = false;
    this.cameraAnimation.onArrive = null;
  }

  /** The camera the area focus is computed for (field of view, aspect, orbit limits). */
  private focusView(): FocusView | null {
    if (!this.camera || !this.controls || this.callbacks.noAreaFocus) return null;
    return {
      fovY: THREE.MathUtils.degToRad(this.camera.fov),
      aspect: this.camera.aspect || 1,
      minDistance: this.controls.minDistance ?? 0,
      maxDistance: this.controls.maxDistance ?? Number.POSITIVE_INFINITY,
    };
  }

  /** Radius of the current model's bounding sphere (#268: camera steps scale with it); `null` without a model. */
  private modelRadius(): number | null {
    const loader = this.modelManager.getCurrentModel()?.modelLoader;
    if (!loader) return null;
    const box = new THREE.Box3().setFromObject(loader);
    return box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere()).radius;
  }

  /** A preset view (#268): the whole current model seen from `direction`, flown to like the default view. */
  private viewModelFrom(direction: THREE.Vector3, margin = 1.2, byUser = true): void {
    const loader = this.modelManager.getCurrentModel()?.modelLoader;
    if (!this.camera || !this.controls || !loader) return;
    const box = new THREE.Box3().setFromObject(loader);
    // The view asked for now wins over an area focus still being computed (it is kept for "Zaměřit oblast").
    if (byUser) this.viewGeneration++;
    const { center, targetPos, radius } = SceneSetup.fitCameraToBox(this.camera, this.controls, box, margin, direction);
    this.applyCameraFitConstraints(center, radius, targetPos.distanceTo(center));
    this.startCameraAnimation(targetPos, center, undefined, 'orbit');
    this.startAnimation();
  }

  /**
   * The default view asked for by the app, not by the user (#615): a subchapter without an area after one with it. An
   * area focus still being computed is dropped; a highlight asked for meanwhile still flies.
   */
  showDefaultView(): void {
    this.dropPendingAreaFocus();
    this.viewModelFrom(new THREE.Vector3(...DEFAULT_VIEW_DIRECTION), 1.2, false);
  }

  /** Keeps clipping planes and orbit limits proportional to the model size (tiny and huge models alike). */
  private applyCameraFitConstraints(center: THREE.Vector3, radius: number, targetDistance: number): void {
    if (!this.camera || !this.controls) return;
    const safeRadius = Math.max(radius, 0.01);
    const safeDistance = Math.max(targetDistance, this.camera.position.distanceTo(center), safeRadius);
    this.controls.minDistance = Math.max(0.001, safeRadius * 0.01);
    this.controls.maxDistance = Math.max(this.controls.minDistance + 1, safeRadius * 20, safeDistance * 6);
    const near = Math.max(0.0001, Math.min(safeRadius * 0.05, safeDistance / 100));
    this.camera.near = near;
    this.camera.far = Math.max(near + 10, safeDistance + safeRadius * 20);
    this.camera.updateProjectionMatrix();
  }

  /** Keeps clipping planes stable while the user zooms very close. */
  private updateDynamicCameraClipping(): void {
    if (!this.camera || !this.controls) return;
    const loader = this.modelManager.getCurrentModel()?.modelLoader;
    if (!loader) return;
    const box = new THREE.Box3().setFromObject(loader);
    if (box.isEmpty()) return;
    const radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 0.0001);
    const distance = Math.max(this.camera.position.distanceTo(this.controls.target), 0.0001);
    const near = Math.max(0.00005, Math.min(radius * 0.05, distance / 80));
    const far = Math.max(near + 10, distance + radius * 30);
    if (Math.abs(this.camera.near - near) > 1e-6 || Math.abs(this.camera.far - far) > 1e-3) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }

  // ========== Public API ==========

  /** Registers a model (or links a question / replaces its file); nothing is downloaded until it is shown. */
  async loadModel(modelUrl: string, modelId: string, mainModel: boolean, questionId: string | null): Promise<void> {
    await this.runWithAction('load-model', () => this.modelManager.loadModel(modelUrl, modelId, mainModel, questionId));
  }

  /**
   * The user removed the model (e.g. deleted its file): out of the scene, GPU memory freed, and forgotten, so a later
   * display request cannot bring the deleted model back.
   */
  async removeModel(modelId: string): Promise<void> {
    await this.runWithAction('remove-model', async () => {
      this.dropPendingAreaFocus();
      await this.modelManager.removeModel(modelId, (obj) => this.disposalManager.disposeObject(obj));
      this.modelManager.forgetModel(modelId);
      this.partsBlend?.sync();
      this.render();
    });
  }

  /**
   * The model is the one in the scene. Switching its texture and highlighting do nothing otherwise: only
   * {@link showModelById} downloads a model.
   */
  holds(modelId: string): boolean {
    return this.modelManager.getCurrentModel()?.id === modelId;
  }

  /** Another model is chosen: the one on screen leaves the stage at once, before anything of the new one arrives. */
  leaveStage(): void {
    this.dropPendingAreaFocus();
    this.modelManager.detachCurrent();
    this.partsBlend?.sync();
    this.render();
  }

  /**
   * Shows a model. If it is already in the scene only the main texture and the camera are reset; otherwise it is
   * downloaded (or taken from the cache), parsed and added, and the perf mark `mish:model-rendered` is set after its
   * first frame. `textures`: those of the model still downloading beside its file; it is drawn once they are there.
   */
  async showModelById(
    modelId: string,
    signal?: AbortSignal,
    textures?: Promise<unknown>,
  ): Promise<ModelSwitchResult<Model | null>> {
    this.dropPendingAreaFocus();
    const currentModel = this.modelManager.getCurrentModel();
    const attached = !!(currentModel?.modelLoader && this.scene?.children.includes(currentModel.modelLoader));

    if (currentModel && currentModel.id === modelId && attached) {
      await textures;
      await this.textureManager.switchToMainTexture(currentModel);
      this.partsBlend?.sync();
      await this.fitCameraToModel(currentModel.id);
      return { model: currentModel, lastSelectedTextureId: this.lastSelectedTextureId };
    }

    return this.runWithAction('show-model', async () => {
      const auth = await this.getAuthHeaders();
      const result = await this.withSignal(signal, (linked) =>
        this.modelManager.showModelById(
          modelId,
          (m) => void this.fitCameraToModel(m.id),
          auth,
          this.progress,
          linked,
          textures,
        ),
      );
      this.callbacks.onProgress?.(100, 'done');
      this.lastSelectedTextureId = result.lastSelectedTextureId;
      this.partsBlend?.sync();
      this.render();

      const shown = result.model;
      if (shown?.modelLoader && this.scene?.children.includes(shown.modelLoader)) {
        await this.waitForNextFrame();
        // Not one left while the frame was waited for.
        if (!this.disposed && this.modelManager.getCurrentModel() === shown) {
          this.render();
          performance.mark(MODEL_RENDERED_MARK, { detail: { modelId: shown.id } });
          this.callbacks.onModelRendered?.(shown.id);
        }
      }
      return result;
    });
  }

  async addMainTexture(textureUrl: string, modelId: string, signal?: AbortSignal): Promise<void> {
    await this.runWithAction('add-main-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      if (model) {
        const auth = await this.getAuthHeaders();
        await this.withSignal(signal, (linked) =>
          this.textureManager.addMainTexture(textureUrl, model, auth, this.textureProgress, linked),
        );
      }
      this.doneUnlessBusy();
    });
  }

  async removeMainTexture(modelId: string): Promise<void> {
    await this.runWithAction('remove-main-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      if (model) this.lastSelectedTextureId = await this.textureManager.removeMainTexture(model);
    });
  }

  async addOtherTexture(textureUrl: string, textureId: string, modelId: string, signal?: AbortSignal): Promise<void> {
    await this.runWithAction('add-other-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      if (model) {
        const auth = await this.getAuthHeaders();
        await this.withSignal(signal, (linked) =>
          this.textureManager.addOtherTexture(textureUrl, textureId, model, auth, this.textureProgress, linked),
        );
      }
      this.doneUnlessBusy();
    });
  }

  async removeOtherTexture(modelId: string, textureId: string): Promise<void> {
    const currentModel = this.modelManager.getCurrentModel();
    if (currentModel?.id === modelId && this.lastSelectedTextureId === textureId) {
      await this.switchToMainTexture(modelId);
      return;
    }
    await this.runWithAction('remove-other-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      if (model) this.lastSelectedTextureId = await this.textureManager.removeOtherTexture(model, textureId);
    });
  }

  async switchOtherTexture(modelId: string, textureId: string): Promise<void> {
    if (!this.holds(modelId)) return;
    await this.runWithAction('switch-other-texture', async () => {
      this.dropPendingAreaFocus();
      const model = this.modelManager.getCurrentModel();
      if (model) {
        this.lastSelectedTextureId = (
          await this.textureManager.switchOtherTexture(textureId, model)
        ).lastSelectedTextureId;
        this.partsBlend?.sync();
      }
      this.render();
    });
  }

  async switchToMainTexture(modelId: string): Promise<void> {
    if (!this.holds(modelId)) return;
    await this.runWithAction('switch-main-texture', async () => {
      this.dropPendingAreaFocus();
      const model = this.modelManager.getCurrentModel();
      // Without a main texture: the look of the model's file again.
      if (model) {
        this.lastSelectedTextureId = (await this.textureManager.switchToMainTexture(model)).lastSelectedTextureId;
        this.partsBlend?.sync();
      }
      this.render();
    });
  }

  /**
   * Highlights an area: `maskColor` over the main texture where the mask texture `textureId` has that colour, then
   * flies the camera to it. Without a texture or colour it shows the last other texture instead.
   */
  async applyMaskToMainTexture(
    modelId: string,
    textureId: string | null,
    maskColor: string | null,
    opacity = 0.5,
    correct: { textureId: string; color: string } | null = null,
    base: HighlightBase = 'main',
    keepView = false,
  ): Promise<void> {
    if (!this.holds(modelId)) return;

    // Only the correct area (a result without a selected area): outline it on the main texture.
    const selected = textureId != null && maskColor != null;
    if (!selected && !correct) {
      if (this.lastSelectedTextureId) await this.switchOtherTexture(modelId, this.lastSelectedTextureId);
      return;
    }

    await this.runWithAction('apply-mask', async () => {
      const generation = ++this.focusGeneration;
      const view = this.requestedView ?? this.viewGeneration;
      const model = this.modelManager.getCurrentModel();
      if (!model) return;
      const result = await this.textureManager.applyMaskToMainTexture(
        model,
        selected ? textureId : (correct?.textureId ?? ''),
        selected ? maskColor : null,
        () => this.render(),
        opacity,
        correct,
        base,
        selected || correct ? this.focusView() : null,
        this.abort.signal,
      );
      if (!result) return;
      this.lastSelectedTextureId = result.lastSelectedTextureId;
      this.partsBlend?.sync();
      if (!this.disposed) performance.mark(AREA_HIGHLIGHTED_MARK, { detail: { modelId, textureId, color: maskColor } });
      if (!result.focus) return;
      const key = selected ? { modelId, textureId, color: maskColor } : null;
      // The camera flies to the selected area – in the models detail, a chapter's area link and a quiz texture question
      // alike (#268). A result opens with its correct area in view instead (also without an answer), and keeps the
      // selected area's focus – without an answer the correct one's – for "Zaměřit oblast" ({@link focusArea}). The
      // focus settles after this operation, so the
      // next highlight never waits for it; one that settles after a newer highlight, a texture switch or dispose is
      // dropped.
      this.pendingAreaFocus = Promise.all([result.focus, result.correctFocus]).then(
        ([focus, correctFocus]) => {
          if (this.disposed || generation !== this.focusGeneration) return;
          // An area drawn again (`keepView`) keeps the view, and so does any camera input meanwhile (a preset, the
          // default view, a turn, a drag – the user took over after choosing the area).
          const free = !keepView && view === this.viewGeneration;
          if (free && correct && correctFocus)
            this.animateCameraToMask(correctFocus, { modelId, textureId: correct.textureId, color: correct.color });
          if (!key) {
            if (correct && correctFocus)
              this.lastFocus = { modelId, textureId: correct.textureId, color: correct.color, focus: correctFocus };
            return;
          }
          if (!focus) return;
          if (free && !correct) this.animateCameraToMask(focus, key);
          else this.lastFocus = { ...key, focus };
        },
        () => undefined,
      );
    });
  }

  /**
   * How an areas texture is shown (#455). `over-main` loads the blend's code the first time (a chunk of its own,
   * ./partsBlend.ts), which builds the shown areas texture's premultiplied coverage in the worker once; back to `as-is`
   * frees what the mode held. When it cannot be shown, the scene goes back to `as-is` and says so
   * (`onPartsAsIs`).
   */
  async setPartsTextureMode(mode: PartsTextureMode): Promise<void> {
    if (mode === this.partsMode) return;
    this.partsMode = mode;
    if (mode === 'over-main' && !this.partsBlend) return this.loadPartsBlend();
    this.partsBlend?.sync(mode === 'as-is');
    this.render();
  }

  /** Over the main texture cannot be shown (the blend has put the materials back already). */
  private partsAsIs = (): void => {
    this.partsMode = 'as-is';
    this.callbacks.onPartsAsIs?.();
  };

  private loadPartsBlend(): Promise<void> {
    return this.importPartsBlend().then(
      (code) => {
        if (this.disposed || this.partsBlend) return;
        this.partsBlend = code.createPartsBlend({
          state: () => ({
            model: this.modelManager.getCurrentModel(),
            over: this.partsMode === 'over-main',
            partsId: this.lastSelectedTextureId,
          }),
          renderer: () => this.renderer,
          render: this.render,
          fallback: this.partsAsIs,
          startWorker: createMaskWorker,
          areas: this.callbacks.getAreas,
          unavailable: (modelId, textureId, palette) =>
            this.callbacks.onPartsUnavailable?.(modelId, textureId, palette),
        });
        this.partsBlend.sync();
        this.render();
      },
      // (offline, a new release replaced the chunk) As it is; the next choice tries again.
      this.partsAsIs,
    );
  }

  /**
   * Flies the camera back to a highlighted area ("Zaměřit oblast", #268) from the focus computed with its highlight;
   * the distance is recomputed for the current view (the canvas may have been resized). `false` when that area has
   * no focus (not highlighted on this model, or no triangle shows it).
   */
  focusArea(modelId: string, textureId: string, color: string): boolean {
    if (this.disposed) return false;
    const last = this.lastFocus;
    const current = this.modelManager.getCurrentModel();
    if (!last || !current || current.id !== modelId || last.modelId !== modelId) return false;
    if (last.textureId !== textureId || last.color.toLowerCase() !== color.toLowerCase()) return false;
    const view = this.focusView();
    const { focus } = last;
    const distance = view ? focusDistance(focus.radius, view) : focus.distance;
    const position = new THREE.Vector3(...focus.direction)
      .multiplyScalar(distance)
      .add(new THREE.Vector3(...focus.target));
    this.animateCameraToMask(focus, { modelId, textureId, color: last.color }, position);
    this.startAnimation();
    return true;
  }

  /**
   * The scene leaves the last highlighted area (another model, a texture, removed or cleared): a focus still being
   * computed for it must not fly the camera (#268, DEVCR-268 R2-M1), and its worker is stopped.
   */
  private dropPendingAreaFocus(): void {
    this.focusGeneration++;
    this.textureManager.cancelPendingFocus();
  }

  /** Settles when the focus of the last highlight has been applied or dropped (#268). */
  areaFocusSettled(): Promise<void> {
    return this.pendingAreaFocus;
  }

  /** The focus of the last highlighted area (#268), e.g. what hides it; `null` before any. */
  getLastAreaFocus(): LastFocus | null {
    return this.lastFocus ? { ...this.lastFocus, focus: { ...this.lastFocus.focus } } : null;
  }

  /** JPEG data URL of the model at `width` × `height`, with the main texture (for the model's thumbnail). */
  async getThumbnail(modelId: string, width: number, height: number): Promise<string> {
    await this.waitForIdleActions();

    const active = this.modelManager.getCurrentModel();
    const targetModelId = active?.modelLoader ? active.id : modelId;
    let model = this.modelManager.getCurrentModel();
    if (!model || model.id !== targetModelId || !model.modelLoader) await this.showModelById(targetModelId);
    model = this.modelManager.getCurrentModel();
    if (!model || model.id !== targetModelId || !model.modelLoader) {
      throw new Error('Model is not ready for thumbnail generation');
    }

    await this.fitCameraToModel(targetModelId);
    await this.waitForSceneSettle(5000);
    if (!this.renderer || !this.camera || !this.controls) throw new Error('Renderer or camera not initialized');

    const originalSize = new THREE.Vector2();
    this.renderer.getSize(originalSize);
    const originalAspect = this.camera.aspect;
    const originalSelectedTextureId = this.lastSelectedTextureId;

    try {
      if (model.loadedMainTexture) {
        await this.textureManager.switchToMainTexture(model);
        this.lastSelectedTextureId = null;
        this.partsBlend?.sync();
      }
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.render();
      await this.waitForSceneSettle(1500);
      this.render();
      return this.renderer.domElement.toDataURL('image/jpeg', 1.0);
    } finally {
      this.renderer.setSize(originalSize.x, originalSize.y, false);
      this.camera.aspect = originalAspect;
      this.camera.updateProjectionMatrix();
      if (originalSelectedTextureId && model.getOtherTexture(originalSelectedTextureId)) {
        const restored = await this.textureManager.switchOtherTexture(originalSelectedTextureId, model);
        this.lastSelectedTextureId = restored.lastSelectedTextureId;
      } else {
        this.lastSelectedTextureId = originalSelectedTextureId;
        if (originalSelectedTextureId === null && model.loadedMainTexture) {
          await this.textureManager.switchToMainTexture(model);
        }
      }
      this.partsBlend?.sync();
      this.render();
    }
  }

  /** Removes everything from the scene except the light. */
  async clear(): Promise<void> {
    await this.runWithAction('clear', async () => {
      this.dropPendingAreaFocus();
      if (this.scene && this.ambientLight) {
        this.disposalManager.clearScene(this.scene, this.ambientLight, this.modelManager.getCurrentModel());
      }
      this.render();
    });
  }

  /** Stops rendering, cancels downloads, frees the GPU (context loss) and removes every listener. */
  dispose(): void {
    this.disposed = true;
    this.callouts?.tracker.cancel();
    this.callouts?.pass?.dispose();
    this.callouts = null;
    this.partsBlend?.dispose();
    this.abort.abort();
    this.stopAnimation();
    this.stage?.dispose();
    this.stage = null;
    this.controls?.dispose?.();
    this.disposalManager.disposeRenderer(this.renderer);
    this.disposalManager.disposeSceneMaterials(this.scene);
    if (this.windowResizeHandler) {
      window.removeEventListener('resize', this.windowResizeHandler);
      this.windowResizeHandler = null;
    }
    this.keyboardUnbind?.();
    this.keyboardUnbind = null;
    this.interruptUnbind?.();
    this.interruptUnbind = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.eventManager?.dispose();
    this.modelManager.clear();
    this.cameraActions = null;
  }

  /** Animates the camera so the model (default: the current one) fills the view with `margin`. */
  async fitCameraToModel(modelId: string | null, margin = 1.2): Promise<void> {
    if (!this.camera || !this.controls) return;

    let model: Model | null;
    if (modelId) {
      model = this.modelManager.findModel(modelId);
      if (!model) {
        try {
          await this.showModelById(modelId);
          model = this.modelManager.getCurrentModel();
        } catch {
          console.warn('fitCameraToModel: model not found', modelId);
          return;
        }
      }
    } else {
      model = this.modelManager.getCurrentModel();
    }
    if (!model?.modelLoader) return;

    const box = new THREE.Box3().setFromObject(model.modelLoader);
    // The direction is kept: the one a running flight is heading to (#615), else a point on its way would stay.
    const flight = this.cameraAnimation;
    const heading = flight.active ? flight.targetPos!.clone().sub(flight.controlsTargetTarget!) : undefined;
    const { center, targetPos, radius } = SceneSetup.fitCameraToBox(
      this.camera,
      this.controls,
      box,
      margin,
      ...(heading ? [heading] : []),
    );
    this.applyCameraFitConstraints(center, radius, targetPos.distanceTo(center));
    this.startCameraAnimation(targetPos, center);
    this.startAnimation();
  }

  /** Background colour (#280: the only kind left); applied after init if called before. */
  async setBackground(bgSpec: BackgroundSpec): Promise<void> {
    const normalized = normalizeBackgroundSpec(bgSpec);
    if (!normalized) {
      console.warn('Invalid background spec', bgSpec);
      return;
    }
    this.currentBackgroundSpec = cloneSpec(normalized);
    if (!this.scene) {
      this.pendingBackgroundSpec = cloneSpec(normalized);
      return;
    }

    this.scene.background = new THREE.Color(normalized.value);
    this.pendingBackgroundSpec = null;
    this.render();
  }

  /** Back to the default: no background, the container's token colour shows through the transparent canvas. */
  async restoreDefaultBackground(): Promise<void> {
    this.currentBackgroundSpec = null;
    this.pendingBackgroundSpec = null;
    if (!this.scene) return;
    this.scene.background = null;
    this.render();
  }

  getBackgroundSpec(): BackgroundSpec | null {
    return cloneSpec(this.currentBackgroundSpec);
  }

  /** Runs `operation` with the scene's signal linked to the operation's own one; the link is released afterwards. */
  private async withSignal<T>(
    signal: AbortSignal | undefined,
    operation: (linked: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const link = linkSignals(this.abort.signal, signal);
    try {
      return await operation(link.signal);
    } finally {
      link.release();
    }
  }

  private progress: ProgressCallback = (percent, phase) => this.callbacks.onProgress?.(percent, phase);

  /** Beside a model file the progress is the file's, and says so itself when it goes on to wait for the textures. */
  private textureProgress: ProgressCallback = (percent, phase) => {
    if (!this.actionQueue.includes('show-model')) this.progress(percent, phase);
  };

  /** Textures download side by side: the progress is over with the last of them. */
  private doneUnlessBusy(): void {
    if (this.actionQueue.length === 1) this.callbacks.onProgress?.(100, 'done');
  }

  /** `Authorization: Bearer <token>` from the host, or no header without a token (R16). */
  private async getAuthHeaders(): Promise<AuthHeaders> {
    const token = await this.callbacks.getToken?.();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  private async waitForIdleActions(maxWaitMs = 12000): Promise<void> {
    const startedAt = Date.now();
    while (this.actionQueue.length > 0) {
      if (Date.now() - startedAt > maxWaitMs) throw new Error('Timed out waiting for Three.js actions to finish');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Reports the running operation to the host (`onBusyChange`), the innermost one while they nest. */
  private async runWithAction<T>(description: string, action: () => Promise<T>): Promise<T> {
    this.actionQueue.push(description);
    this.callbacks.onBusyChange?.(description);
    try {
      return await action();
    } finally {
      const index = this.actionQueue.lastIndexOf(description);
      if (index !== -1) this.actionQueue.splice(index, 1);
      this.callbacks.onBusyChange?.(this.actionQueue.at(-1) ?? null);
    }
  }
}

function normalizeBackgroundSpec(bgSpec: BackgroundSpec | null | undefined): BackgroundSpec | null {
  // Checked at run time too: a host written in plain JS, or an old spec ('image', 'cube'), is refused, not drawn.
  if (!bgSpec || typeof bgSpec !== 'object' || bgSpec.type !== 'color') return null;
  const { value } = bgSpec;
  if (typeof value === 'number' && Number.isFinite(value)) return { type: 'color', value };
  if (typeof value === 'string' && value.trim()) return { type: 'color', value: value.trim() };
  return { type: 'color', value: 0x000000 };
}

function cloneSpec(spec: BackgroundSpec | null): BackgroundSpec | null {
  return spec ? (JSON.parse(JSON.stringify(spec)) as BackgroundSpec) : null;
}
