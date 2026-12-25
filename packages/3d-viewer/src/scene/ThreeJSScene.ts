import * as THREE from 'three';
import type { AreaAnchor } from './areaAnchors';
import { AreaFocusCoordinator, type LastFocus } from './AreaFocusCoordinator';
import { CalloutController } from './CalloutController';
import type { CalloutFrame } from './CalloutTracker';
import type { CameraActions } from './CameraActions';
import { CameraRig, type ViewPose } from './CameraRig';
import { DisposalManager } from './DisposalManager';
import { linkSignals } from './download';
import { EventManager } from './EventManager';
import { Model } from './Model';
import { ModelManager } from './ModelManager';
import { SceneSetup } from './SceneSetup';
import type { createStageControl, StageControl } from './StageControl';
import { createMaskWorker, TextureManager } from './TextureManager';
import type {
  AuthHeaders,
  BackgroundSpec,
  HighlightBase,
  ModelSwitchResult,
  PartsTextureMode,
  ProgressCallback,
  SceneCallbacks,
} from './types';

export { AREA_FOCUSED_MARK, type LastFocus } from './AreaFocusCoordinator';
export { prefersReducedMotion, type ViewPose } from './CameraRig';

/** Performance mark set when a model's first frame is drawn (#20; read by perf tests and RUM). */
export const MODEL_RENDERED_MARK = 'mish:model-rendered';
/**
 * performance mark after an area highlight was drawn on the main texture (detail: model, mask texture, colour). The
 * release e2e waits for it: the button state and the status line change even when the worker fails (BUG 1 of the
 * real-model validation), the highlight itself only shows here and on the canvas.
 */
export const AREA_HIGHLIGHTED_MARK = 'mish:area-highlighted';
/**
 * One Three.js scene (ported from the old `ThreeJSScene.ts`, the orchestrator of the managers). Vaadin is gone: the
 * host passes {@link SceneCallbacks} instead of `$server`, the camera panel is a React component driving
 * {@link getCameraActions}. Every download runs with the scene's `AbortSignal` (aborted by {@link dispose}, leaving
 * the page) combined with the signal of its own operation, so a cancel or a removal aborts only that operation.
 *
 * Operations are not serialised here; `ViewerController` runs them one after another per scene.
 */
export class ThreeJSScene {
  /** The camera, its controls, flights and input (./CameraRig.ts). */
  private readonly rig: CameraRig;
  private scene: THREE.Scene | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private ambientLight: THREE.AmbientLight | null = null;

  private modelManager = new ModelManager(null);
  private textureManager = new TextureManager();
  private eventManager: EventManager | null = null;
  private disposalManager = new DisposalManager();
  /** The area callouts (./CalloutController.ts). */
  private readonly callouts: CalloutController;
  /** The flights to highlighted areas (./AreaFocusCoordinator.ts). */
  private readonly areaFocus: AreaFocusCoordinator;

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
  private abort = new AbortController();
  private disposed = false;
  private stage: ReturnType<typeof createStageControl> | null = null;
  private currentBackgroundSpec: BackgroundSpec | null = null;
  private pendingBackgroundSpec: BackgroundSpec | null = null;

  constructor(private readonly callbacks: SceneCallbacks = {}) {
    this.modelManager.quiet = !!callbacks.quietErrors;
    this.textureManager.quiet = !!callbacks.quietErrors;
    this.rig = new CameraRig({
      host: callbacks,
      model: () => this.modelManager.getCurrentModel()?.modelLoader ?? null,
      render: () => this.render(),
      start: () => this.startAnimation(),
    });
    this.callouts = new CalloutController({
      camera: () => this.rig.camera,
      renderer: () => this.renderer,
      model: () => this.modelManager.getCurrentModel(),
      findModel: (modelId) => this.modelManager.findModel(modelId),
      textures: () => this.textureManager,
      withSignal: (signal, operation) => this.withSignal(signal, operation),
      start: () => this.startAnimation(),
      load: () => import('./calloutRuntime'),
    });
    this.areaFocus = new AreaFocusCoordinator({
      rig: this.rig,
      host: callbacks,
      model: () => this.modelManager.getCurrentModel(),
      cancel: () => this.textureManager.cancelPendingFocus(),
      start: () => this.startAnimation(),
      signal: this.abort.signal,
    });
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
      const camera = SceneSetup.createCamera();
      this.scene = SceneSetup.createScene();
      this.renderer = SceneSetup.createRenderer(canvas);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.ambientLight = SceneSetup.createAmbientLight();
      this.scene.add(this.ambientLight);
      const controls = SceneSetup.createControls(camera, this.renderer.domElement);
      // At once: from here on `dispose` reaches the controls through the rig, also if something below throws.
      this.rig.attach(camera, controls, canvas);
      this.modelManager.setScene(this.scene);

      this.eventManager = new EventManager(camera, this.scene, this.renderer, canvas, this.callbacks.onAreaPicked);
      const resizeHandler = this.eventManager.createResizeHandler(() => this.render());
      if (this.windowResizeHandler) window.removeEventListener('resize', this.windowResizeHandler);
      this.windowResizeHandler = resizeHandler;
      window.addEventListener('resize', resizeHandler);
      this.resizeObserver = this.eventManager.registerResizeObserver(resizeHandler);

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

  /** The camera operations (the panel buttons and the keyboard drive the same ones). */
  getCameraActions(): CameraActions | null {
    return this.rig.actions;
  }

  /**
   * The extra controls of the landing page's stage (#295): horizontal turn only, self-rotation, anchors projected onto
   * the canvas. `null` before {@link init}, and for a host that brings no `createStage`. Only the stage uses it, so the
   * viewer behaves as before everywhere else.
   */
  getStage(): StageControl | null {
    const { camera, controls } = this.rig;
    const { createStage } = this.callbacks;
    if (!createStage || !camera || !controls || !this.renderer || !this.scene) return null;
    this.stage ??= createStage({
      camera,
      controls,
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
    return this.rig.getView();
  }

  /**
   * Looks from `view` at once, ending a running flight. It is not the user's camera input: a view asked for meanwhile
   * ("the whole model", #724) still comes after it.
   */
  setView(view: ViewPose): void {
    this.rig.setView(view);
  }

  /** Signal of the scene (aborted by {@link dispose}). */
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  private render = (): void => {
    // Nothing is drawn after a dispose (#577): it has freed the geometries of what is still in the scene.
    const camera = this.rig.camera;
    if (!this.disposed && this.renderer && this.scene && camera) this.renderer.render(this.scene, camera);
  };

  private waitForNextFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  private async waitForSceneSettle(maxWaitMs = 2500): Promise<void> {
    const start = Date.now();
    while (this.rig.flying && Date.now() - start < maxWaitMs) await this.waitForNextFrame();
    await this.waitForNextFrame();
    await this.waitForNextFrame();
  }

  /** Render loop: the camera (flight and controls), the stage, the callouts, the frame. */
  private animate = (): void => {
    if (!this.isAnimating) return;
    this.rig.step();
    this.stage?.beforeRender();
    this.rig.follow();
    this.callouts.update();
    this.render();
    this.stage?.frame();
    this.animationId = requestAnimationFrame(this.animate);
  };

  /** The anchors of the callouts of one texture (#286, {@link CalloutController.computeAnchors}). */
  computeAreaAnchors(
    modelId: string,
    textureId: string,
    areas: readonly { key: string; color: string }[],
    signal?: AbortSignal,
  ): Promise<AreaAnchor[] | null> {
    return this.callouts.computeAnchors(modelId, textureId, areas, signal);
  }

  /** Starts tracking the callouts of `modelId` (#286, {@link CalloutController.track}). */
  setCallouts(modelId: string, anchors: readonly AreaAnchor[], onFrame: (frame: CalloutFrame) => void): Promise<void> {
    return this.callouts.track(modelId, anchors, onFrame);
  }

  /** Stops the callouts: the last frame is empty. */
  clearCallouts(): void {
    this.callouts.clear();
  }

  /** The selected area has priority among the callouts (#286). */
  setCalloutSelected(key: string | null): void {
    this.callouts.select(key);
  }

  private startAnimation(): void {
    if (this.isAnimating) return;
    this.isAnimating = true;
    this.animate();
  }

  private stopAnimation(): void {
    this.isAnimating = false;
    this.rig.pause();
    if (this.animationId !== null) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
    this.renderer?.setAnimationLoop(null);
  }

  /**
   * A highlight or "Zaměřit oblast" is asked for now, and may run only later (behind the model's download, or an area
   * focus still being computed): camera input from here on wins over its flight (#615).
   *
   * @returns whether the user has left the camera alone since
   */
  holdView(): () => boolean {
    return this.rig.holdView();
  }

  /**
   * The default view asked for by the app, not by the user (#615): a subchapter without an area after one with it. An
   * area focus still being computed is dropped; a highlight asked for meanwhile still flies.
   */
  showDefaultView(): void {
    this.areaFocus.drop();
    this.rig.showDefaultView();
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
      this.areaFocus.drop();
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
    this.areaFocus.drop();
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
    this.areaFocus.drop();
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
      this.showTexture(result.lastSelectedTextureId);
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
        try {
          await this.withSignal(signal, (linked) =>
            this.textureManager.addMainTexture(textureUrl, model, auth, this.textureProgress, linked),
          );
        } catch (error) {
          if (!signal?.aborted) await this.dropOutdatedTexture(modelId, '', textureUrl);
          throw error;
        }
      }
      this.doneUnlessBusy();
    });
  }

  /**
   * The texture shown now (`null`: the main one or the file's materials); the blend of the areas texture over the main
   * one follows it. A removal forgets the id only when it takes that texture off the screen: the shown one (the main
   * one takes its place), or the main one of the model on screen (its file's materials do, at once).
   */
  private showTexture(textureId: string | null): void {
    this.lastSelectedTextureId = textureId;
    this.partsBlend?.sync();
  }

  async removeMainTexture(modelId: string): Promise<void> {
    await this.runWithAction('remove-main-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      if (!model) return;
      const shown = await this.textureManager.removeMainTexture(model);
      // Another model's main texture is not on screen (#787).
      if (this.modelManager.getCurrentModel() === model) this.lastSelectedTextureId = shown;
    });
  }

  async addOtherTexture(textureUrl: string, textureId: string, modelId: string, signal?: AbortSignal): Promise<void> {
    await this.runWithAction('add-other-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      if (model) {
        const replacing = model.hasOtherTexture(textureId);
        const auth = await this.getAuthHeaders();
        try {
          await this.withSignal(signal, (linked) =>
            this.textureManager.addOtherTexture(
              textureUrl,
              textureId,
              model,
              auth,
              this.textureProgress,
              linked,
              (next) => this.partsBlend?.prepare(next, textureId, linked),
              (map) => this.partsBlend?.sourceOf(map),
            ),
          );
          // The blend takes the new file's coverage, and the frame shows it (#805).
          if (replacing) {
            this.partsBlend?.sync();
            this.render();
          }
        } catch (error) {
          if (!signal?.aborted) await this.dropOutdatedTexture(modelId, textureId, textureUrl);
          throw error;
        }
      }
      this.doneUnlessBusy();
    });
  }

  /**
   * `url` is not coming (failed, or its load cancelled): the file it was to replace is the model's no more (#805).
   * `textureId` `''` is the main texture.
   */
  async dropOutdatedTexture(modelId: string, textureId: string, url: string): Promise<void> {
    const model = this.modelManager.findModel(modelId);
    if (textureId) {
      const held = model?.getOtherTexture(textureId);
      if (held && held.texture.userData['url'] !== url) await this.removeOtherTexture(modelId, textureId);
    } else if (model?.mainTexture && model.mainTexture !== url) {
      // Also from under a highlight; another texture chosen is shown again.
      const shown = this.lastSelectedTextureId;
      await this.removeMainTexture(modelId);
      if (shown) await this.switchOtherTexture(modelId, shown);
      else this.render();
    }
  }

  async removeOtherTexture(modelId: string, textureId: string): Promise<void> {
    const currentModel = this.modelManager.getCurrentModel();
    if (currentModel?.id === modelId && this.lastSelectedTextureId === textureId) {
      // The main one takes its place, then it goes like any other: a new file may come under its id (#787).
      await this.switchToMainTexture(modelId);
    }
    await this.runWithAction('remove-other-texture', async () => {
      const model = this.modelManager.findModel(modelId);
      // The shown one stays; the blend lets go of what it held for the removed one (#787).
      if (model) await this.textureManager.removeOtherTexture(model, textureId);
      this.partsBlend?.sync();
    });
  }

  async switchOtherTexture(modelId: string, textureId: string): Promise<void> {
    if (!this.holds(modelId)) return;
    await this.runWithAction('switch-other-texture', async () => {
      this.areaFocus.drop();
      const model = this.modelManager.getCurrentModel();
      if (model) {
        this.showTexture((await this.textureManager.switchOtherTexture(textureId, model)).lastSelectedTextureId);
      }
      this.render();
    });
  }

  async switchToMainTexture(modelId: string): Promise<void> {
    if (!this.holds(modelId)) return;
    await this.runWithAction('switch-main-texture', async () => {
      this.areaFocus.drop();
      const model = this.modelManager.getCurrentModel();
      // Without a main texture: the look of the model's file again.
      if (model) {
        this.showTexture((await this.textureManager.switchToMainTexture(model)).lastSelectedTextureId);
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
      const focusOn = this.areaFocus.highlight();
      const model = this.modelManager.getCurrentModel();
      if (!model) return;
      let result: Awaited<ReturnType<TextureManager['applyMaskToMainTexture']>> = null;
      try {
        result = await this.textureManager.applyMaskToMainTexture(
          model,
          selected ? textureId : (correct?.textureId ?? ''),
          selected ? maskColor : null,
          () => this.render(),
          opacity,
          correct,
          base,
          selected || correct ? this.areaFocus.view() : null,
          this.abort.signal,
        );
      } finally {
        // Nothing drawn over a new main texture: the old one does not stay on screen (#805).
        if (!result && model.mainTextureOwed) {
          this.showTexture((await this.textureManager.switchToMainTexture(model)).lastSelectedTextureId);
          this.render();
        }
      }
      if (!result) return;
      this.showTexture(result.lastSelectedTextureId);
      if (!this.disposed) performance.mark(AREA_HIGHLIGHTED_MARK, { detail: { modelId, textureId, color: maskColor } });
      focusOn(
        result,
        selected ? { modelId, textureId, color: maskColor } : null,
        correct && { modelId, textureId: correct.textureId, color: correct.color },
        keepView,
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

  /** "Zaměřit oblast" (#268, {@link AreaFocusCoordinator.focusArea}). */
  focusArea(modelId: string, textureId: string, color: string): boolean {
    return this.areaFocus.focusArea(modelId, textureId, color);
  }

  /** Settles when the focus of the last highlight has been applied or dropped (#268). */
  areaFocusSettled(): Promise<void> {
    return this.areaFocus.settled();
  }

  /** The focus of the last highlighted area (#268), e.g. what hides it; `null` before any. */
  getLastAreaFocus(): LastFocus | null {
    return this.areaFocus.last();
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
    const camera = this.rig.camera;
    if (!this.renderer || !camera) throw new Error('Renderer or camera not initialized');

    const originalSize = new THREE.Vector2();
    this.renderer.getSize(originalSize);
    const originalAspect = camera.aspect;
    const originalSelectedTextureId = this.lastSelectedTextureId;

    try {
      if (model.loadedMainTexture) {
        await this.textureManager.switchToMainTexture(model);
        this.showTexture(null);
      }
      this.renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      this.render();
      await this.waitForSceneSettle(1500);
      this.render();
      return this.renderer.domElement.toDataURL('image/jpeg', 1.0);
    } finally {
      this.renderer.setSize(originalSize.x, originalSize.y, false);
      camera.aspect = originalAspect;
      camera.updateProjectionMatrix();
      let shown = originalSelectedTextureId;
      if (shown && model.getOtherTexture(shown)) {
        shown = (await this.textureManager.switchOtherTexture(shown, model)).lastSelectedTextureId;
      } else if (shown === null && model.loadedMainTexture) {
        await this.textureManager.switchToMainTexture(model);
      }
      this.showTexture(shown);
      this.render();
    }
  }

  /** Removes everything from the scene except the light. */
  async clear(): Promise<void> {
    await this.runWithAction('clear', async () => {
      this.areaFocus.drop();
      if (this.scene && this.ambientLight) {
        this.disposalManager.clearScene(this.scene, this.ambientLight, this.modelManager.getCurrentModel());
      }
      this.render();
    });
  }

  /** Stops rendering, cancels downloads, frees the GPU (context loss) and removes every listener. */
  dispose(): void {
    this.disposed = true;
    this.callouts.dispose();
    this.partsBlend?.dispose();
    this.abort.abort();
    this.stopAnimation();
    this.stage?.dispose();
    this.stage = null;
    this.rig.controls?.dispose?.();
    this.disposalManager.disposeRenderer(this.renderer);
    this.disposalManager.disposeSceneMaterials(this.scene);
    if (this.windowResizeHandler) {
      window.removeEventListener('resize', this.windowResizeHandler);
      this.windowResizeHandler = null;
    }
    this.rig.unbind();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.eventManager?.dispose();
    this.modelManager.clear();
  }

  /** Animates the camera so the model (default: the current one) fills the view with `margin`. */
  async fitCameraToModel(modelId: string | null, margin = 1.2): Promise<void> {
    if (!this.rig.camera) return;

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

    this.rig.fit(model.modelLoader, margin);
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
