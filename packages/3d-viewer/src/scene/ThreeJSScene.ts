import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bindKeyboardControls, createCameraActions, type CameraActions } from './CameraActions';
import { DisposalManager } from './DisposalManager';
import { linkSignals } from './download';
import { EventManager } from './EventManager';
import { Model } from './Model';
import { ModelManager } from './ModelManager';
import { SceneSetup } from './SceneSetup';
import { TextureManager } from './TextureManager';
import type {
  AuthHeaders,
  BackgroundSpec,
  CameraAnimation,
  HighlightBase,
  ModelSwitchResult,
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

  private animationId: number | null = null;
  private isAnimating = false;
  private lastSelectedTextureId: string | null = null;
  private actionQueue: string[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private windowResizeHandler: (() => void) | null = null;
  private keyboardUnbind: (() => void) | null = null;
  private cameraActions: CameraActions | null = null;
  private abort = new AbortController();
  private disposed = false;

  private cameraAnimation: CameraAnimation = {
    active: false,
    start: null,
    duration: 1500,
    startPos: null,
    targetPos: null,
    controlsStartTarget: null,
    controlsTargetTarget: null,
  };

  private currentBackgroundTexture: THREE.Texture | null = null;
  private currentBackgroundSpec: BackgroundSpec | null = null;
  private pendingBackgroundSpec: BackgroundSpec | null = null;

  constructor(private readonly callbacks: SceneCallbacks = {}) {}

  /**
   * Creates camera, scene, renderer, light and controls on `canvas`, binds resize, click (area pick) and the keyboard
   * (arrows turn, + and − zoom, R recentres) and starts the render loop. Models may be registered before.
   */
  async init(canvas: HTMLCanvasElement): Promise<void> {
    await this.runWithAction('init', async () => {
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

      this.cameraActions = createCameraActions(
        this.controls,
        this.camera,
        () => this.render(),
        () => {
          const model = this.modelManager.getCurrentModel();
          if (model) void this.fitCameraToModel(model.id);
        },
      );
      this.keyboardUnbind?.();
      this.keyboardUnbind = bindKeyboardControls(canvas, this.cameraActions);

      if (this.pendingBackgroundSpec) await this.setBackground(this.pendingBackgroundSpec);

      resizeHandler();
      this.startAnimation();
      this.eventManager.registerClickHandler(
        () => this.modelManager.getCurrentModel(),
        () => this.lastSelectedTextureId,
      );
    });
  }

  /** The seven camera operations (the panel buttons and the keyboard drive the same ones). */
  getCameraActions(): CameraActions | null {
    return this.cameraActions;
  }

  /** Signal of the scene (aborted by {@link dispose}). */
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  private render = (): void => {
    if (this.renderer && this.scene && this.camera) this.renderer.render(this.scene, this.camera);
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
      this.camera.position.lerpVectors(anim.startPos, anim.targetPos, t);
      if (anim.controlsStartTarget && anim.controlsTargetTarget) {
        this.controls.target.lerpVectors(anim.controlsStartTarget, anim.controlsTargetTarget, t);
      }
      if (progress >= 1) anim.active = false;
    }
    this.controls?.update();
    this.updateDynamicCameraClipping();
    this.render();
    this.animationId = requestAnimationFrame(this.animate);
  };

  private startAnimation(): void {
    if (this.isAnimating) return;
    this.isAnimating = true;
    this.animate();
  }

  private stopAnimation(): void {
    this.isAnimating = false;
    if (this.animationId !== null) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
    this.renderer?.setAnimationLoop(null);
  }

  /** Flies the camera to face a highlighted area (along the surface normal when known). */
  private animateCameraToMask(maskCenter: THREE.Vector3): void {
    if (!this.camera || !this.controls || !maskCenter) return;
    const currentDistance = this.camera.position.distanceTo(this.controls.target);
    const currentModel = this.modelManager.getCurrentModel();
    const surfaceNormal = currentModel ? this.textureManager.getSurfaceNormal(currentModel, maskCenter) : null;

    const newCameraPos = surfaceNormal
      ? maskCenter.clone().add(surfaceNormal.multiplyScalar(currentDistance * 0.8))
      : maskCenter.clone().add(
          new THREE.Vector3()
            .subVectors(maskCenter, this.controls.target)
            .normalize()
            .multiplyScalar(currentDistance * 0.5),
        );

    this.startCameraAnimation(newCameraPos, maskCenter);
  }

  private startCameraAnimation(targetPos: THREE.Vector3, targetCenter: THREE.Vector3): void {
    if (!this.camera || !this.controls) return;
    Object.assign(this.cameraAnimation, {
      startPos: this.camera.position.clone(),
      targetPos: targetPos.clone(),
      controlsStartTarget: this.controls.target.clone(),
      controlsTargetTarget: targetCenter.clone(),
      start: Date.now(),
      active: true,
    });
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
      await this.modelManager.removeModel(modelId, (obj) => this.disposalManager.disposeObject(obj));
      this.modelManager.forgetModel(modelId);
      this.render();
    });
  }

  /**
   * Shows a model. If it is already in the scene only the main texture and the camera are reset; otherwise it is
   * downloaded (or taken from the cache), parsed and added, and the perf mark `mish:model-rendered` is set after its
   * first frame.
   */
  async showModelById(modelId: string, signal?: AbortSignal): Promise<ModelSwitchResult<Model | null>> {
    const currentModel = this.modelManager.getCurrentModel();
    const attached = !!(currentModel?.modelLoader && this.scene?.children.includes(currentModel.modelLoader));

    if (currentModel && currentModel.id === modelId && attached) {
      await this.textureManager.switchToMainTexture(currentModel);
      await this.fitCameraToModel(currentModel.id);
      return { model: currentModel, lastSelectedTextureId: this.lastSelectedTextureId };
    }

    return this.runWithAction('show-model', async () => {
      const auth = await this.getAuthHeaders();
      const result = await this.withSignal(signal, (linked) =>
        this.modelManager.showModelById(modelId, (m) => void this.fitCameraToModel(m.id), auth, this.progress, linked),
      );
      this.callbacks.onProgress?.(100, 'done');
      this.lastSelectedTextureId = result.lastSelectedTextureId;
      this.render();

      const shown = result.model;
      if (shown?.modelLoader && this.scene?.children.includes(shown.modelLoader)) {
        await this.waitForNextFrame();
        if (!this.disposed) {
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
          this.textureManager.addMainTexture(textureUrl, model, auth, this.progress, linked),
        );
      }
      this.callbacks.onProgress?.(100, 'done');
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
          this.textureManager.addOtherTexture(textureUrl, textureId, model, auth, this.progress, linked),
        );
      }
      this.callbacks.onProgress?.(100, 'done');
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
    if (this.modelManager.getCurrentModel()?.id !== modelId) await this.showModelById(modelId);
    await this.runWithAction('switch-other-texture', async () => {
      const model = this.modelManager.getCurrentModel();
      if (model) {
        this.lastSelectedTextureId = (
          await this.textureManager.switchOtherTexture(textureId, model)
        ).lastSelectedTextureId;
      }
      this.render();
    });
  }

  async switchToMainTexture(modelId: string): Promise<void> {
    if (this.modelManager.getCurrentModel()?.id !== modelId) await this.showModelById(modelId);
    await this.runWithAction('switch-main-texture', async () => {
      const model = this.modelManager.getCurrentModel();
      if (model && (model.loadedMainTexture || model.mainTexture)) {
        this.lastSelectedTextureId = (await this.textureManager.switchToMainTexture(model)).lastSelectedTextureId;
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
  ): Promise<void> {
    if (this.modelManager.getCurrentModel()?.id !== modelId) await this.showModelById(modelId);

    // Only the correct area (a result without a selected area): outline it on the main texture.
    const selected = textureId != null && maskColor != null;
    if (!selected && !correct) {
      if (this.lastSelectedTextureId) await this.switchOtherTexture(modelId, this.lastSelectedTextureId);
      return;
    }

    await this.runWithAction('apply-mask', async () => {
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
      );
      if (!result) return;
      this.lastSelectedTextureId = result.lastSelectedTextureId;
      if (!this.disposed) performance.mark(AREA_HIGHLIGHTED_MARK, { detail: { modelId, textureId, color: maskColor } });
      if (result.maskCenter) this.animateCameraToMask(result.maskCenter);
    });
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
      this.render();
    }
  }

  /**
   * Unlinks a quiz question; when no question uses the model any more (or `force`), removes its textures and the
   * model.
   */
  async clearModel(modelId: string, questionId: string, force: boolean): Promise<void> {
    await this.runWithAction('clear-model', async () => {
      await this.modelManager.removeQuestionId(modelId, questionId);
      const model = this.modelManager.findModel(modelId);
      if (!force && model?.hasQuestions()) return;
      if (model) {
        await this.textureManager.removeMainTexture(model);
        await this.textureManager.removeOtherTextures(model);
      }
      await this.modelManager.removeModel(modelId, (obj) => this.disposalManager.disposeObject(obj));
      this.modelManager.removeFromList(modelId);
      this.render();
    });
  }

  /** Removes everything from the scene except the light. */
  async clear(): Promise<void> {
    await this.runWithAction('clear', async () => {
      if (this.scene && this.ambientLight) {
        this.disposalManager.clearScene(this.scene, this.ambientLight, this.modelManager.getCurrentModel());
      }
      this.render();
    });
  }

  /** Stops rendering, cancels downloads, frees the GPU (context loss) and removes every listener. */
  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.stopAnimation();
    this.disposalManager.disposeRenderer(this.renderer);
    this.disposalManager.disposeSceneMaterials(this.scene);
    if (this.windowResizeHandler) {
      window.removeEventListener('resize', this.windowResizeHandler);
      this.windowResizeHandler = null;
    }
    this.keyboardUnbind?.();
    this.keyboardUnbind = null;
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
    const { center, targetPos, radius } = SceneSetup.fitCameraToBox(this.camera, this.controls, box, margin);
    this.applyCameraFitConstraints(center, radius, targetPos.distanceTo(center));
    this.startCameraAnimation(targetPos, center);
    this.startAnimation();
  }

  /** Background: colour or image (downloaded with the token); applied after init if called before. */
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

    this.disposeCurrentBackgroundTexture();
    switch (normalized.type) {
      case 'color':
        this.scene.background = new THREE.Color(normalized.value);
        break;
      case 'image':
        try {
          const texture = await this.textureManager.loadTextureWithAuth(
            normalized.value,
            await this.getAuthHeaders(),
            undefined,
            this.abort.signal,
          );
          this.scene.background = texture;
          this.currentBackgroundTexture = texture;
        } catch (e) {
          console.error('setBackground image error', e);
        }
        break;
    }
    this.pendingBackgroundSpec = null;
    this.render();
  }

  /** Back to the default: no background, the container's token colour shows through the transparent canvas. */
  async restoreDefaultBackground(): Promise<void> {
    this.currentBackgroundSpec = null;
    this.pendingBackgroundSpec = null;
    if (!this.scene) return;
    this.disposeCurrentBackgroundTexture();
    this.scene.background = null;
    this.render();
  }

  getBackgroundSpec(): BackgroundSpec | null {
    return cloneSpec(this.currentBackgroundSpec);
  }

  private disposeCurrentBackgroundTexture(): void {
    if (!this.currentBackgroundTexture) return;
    try {
      this.currentBackgroundTexture.dispose();
    } catch (e) {
      console.warn('Background texture dispose issue:', e);
    }
    this.currentBackgroundTexture = null;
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
  if (!bgSpec || typeof bgSpec !== 'object') return null;
  switch (bgSpec.type) {
    case 'color': {
      const { value } = bgSpec;
      if (typeof value === 'number' && Number.isFinite(value)) return { type: 'color', value };
      if (typeof value === 'string' && value.trim()) return { type: 'color', value: value.trim() };
      return { type: 'color', value: 0x000000 };
    }
    case 'image':
      return typeof bgSpec.value === 'string' && bgSpec.value.trim()
        ? { type: 'image', value: bgSpec.value.trim() }
        : null;
    default:
      return null;
  }
}

function cloneSpec(spec: BackgroundSpec | null): BackgroundSpec | null {
  return spec ? (JSON.parse(JSON.stringify(spec)) as BackgroundSpec) : null;
}
