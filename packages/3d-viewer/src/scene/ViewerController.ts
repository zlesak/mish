import type { AreaAnchor } from './areaAnchors';
import type { CalloutFrame } from './CalloutTracker';
import { diffModels, type ModelStep } from './diffModels';
import { isAbortError, unlessAborted } from './download';
import { LoadQueue, type QueuedOperation } from './LoadQueue';
import { planSelection } from './planSelection';
import { TextureLoads } from './TextureLoads';
import { ThreeJSScene, type ViewPose } from './ThreeJSScene';
import type {
  HighlightBase,
  HighlightOptions,
  BackgroundSpec,
  PartsTextureMode,
  PictureOptions,
  PictureResult,
  PictureView,
  SceneCallbacks,
} from './types';

/** A texture of a model as the host describes it. */
export interface ViewerTexture {
  id: string;
  url: string;
}

/** A model as the host describes it; the viewer downloads it only when it is shown. */
export interface ViewerModel {
  id: string;
  /** Model file URL (GLB, glTF or OBJ), downloaded with the token (R16). */
  url: string;
  /**
   * Version of the model (`ModelDetail.version`). A new version under the same id is a new model: it is loaded again
   * with its textures, shown again if it is on screen and the area highlight is re-applied to it, even when the URLs
   * did not change (M2-6, W9 follow-up).
   */
  version?: string | number | null;
  /** Shown when the requested model is unknown. */
  main?: boolean;
  questionId?: string | null;
  /** Main texture URL. */
  mainTextureUrl?: string | null;
  /** Other textures (area masks); their colours identify areas. */
  textures?: readonly ViewerTexture[];
}

/** What the scene should show: the active model, which of its textures, and an area highlight. */
export interface ViewerSelection {
  activeModelId: string | null;
  /** `null` = main texture. */
  textureId?: string | null;
  highlight?: { textureId: string; color: string } | null;
  /** The correct area of a result (#40), outlined on the main texture besides the highlight. */
  correctArea?: { textureId: string; color: string } | null;
  /** Where highlights are drawn (#251); default `main`. */
  highlightOn?: HighlightBase;
}

/** For tests and diagnostics (port of the old `getThreeDebugState`). */
export interface ViewerDebugState {
  hasInstance: boolean;
  currentModelId: string | null;
  hasCurrentModelLoader: boolean;
  sceneChildrenCount: number;
  sceneContainsCurrentModelLoader: boolean;
}

type SceneFactory = (callbacks: SceneCallbacks) => ThreeJSScene;

/**
 * Which model a failed operation belonged to (DEVCR-M2-6 F1): the viewer loads the files of every model in `models`,
 * not only the active one, so a failure is attributed to its own model; `null` = the scene as a whole (init,
 * background).
 */
export interface OperationContext {
  modelId: string | null;
  /** The operation had been cancelled (its model removed or replaced, loading stopped) when it failed. */
  stale?: boolean | undefined;
  /** The texture that failed; absent for the model file. */
  textureUrl?: string | undefined;
  /** The same model file has been asked for again since: that answer decides what is shown. */
  superseded?: boolean | undefined;
  /**
   * An area highlight failed (e.g. its worker did not load), {@link highlightKey} of the one asked for: the model
   * itself is as it was (#615).
   */
  highlight?: string | undefined;
}
/** What a highlight draws: the selected area and the correct one. */
type Area = { textureId: string | null; color: string | null } | null | undefined;
const highlightKey = (area: Area, correct: Area) =>
  [area?.textureId, area?.color, correct?.textureId, correct?.color].join(':');
type SceneInternals = {
  modelManager?: { getCurrentModel?: () => { id: string; modelLoader: unknown } | null };
  scene?: { children: unknown[] } | null;
};

/**
 * Drives one {@link ThreeJSScene}: runs its operations one after another (port of the old `three-javascript.ts`
 * bridge with its per-element queue, without `window` globals) and reconciles the declarative props of the React
 * component (`models`, selection) into those operations. Only the downloads of one model run side by side: its
 * textures, and its file while they come.
 *
 * A failed operation does not stop the queue; a cancelled download (leaving the page, the cancel button, removing the
 * model being loaded) is not an error.
 */
export class ViewerController {
  private scene: ThreeJSScene | null = null;
  private readonly queue = new LoadQueue((error, about) => this.report(error, about));
  private known = new Map<string, ViewerModel>();
  private shown: ViewerSelection = { activeModelId: null, textureId: null, highlight: null, correctArea: null };
  /** The correct area as of the last mask applied (it is part of every re-applied highlight). */
  private correct: { textureId: string; color: string } | null = null;
  /** An area is what was asked for last: a highlight is on screen, not a texture chosen since (#805). */
  private lit = false;
  /** Where highlights are drawn, as of the last selection (#251). */
  private highlightOn: HighlightBase = 'main';
  private readonly textureLoads = new TextureLoads();
  /** The number of the latest request to show each model. */
  private shows = new Map<string, number>();
  /** Area highlight strength 0–1 (the old `window.THREEJS_MASK_OPACITY`). */
  maskOpacity = 0.5;
  /** How an areas texture is shown (#455); kept for a scene made by a later {@link init}. */
  private partsMode: PartsTextureMode = 'as-is';

  private failedHighlight: string | null = null;
  /** A default view asked for and not shown yet: whether the camera is still ours to move. */
  private defaultView: (() => boolean) | null = null;

  constructor(
    private readonly callbacks: SceneCallbacks & {
      onError?: (error: unknown, context: OperationContext) => void;
      onTextureLoaded?: (textureUrl: string) => void;
    } = {},
    private readonly createScene: SceneFactory = (cb) => new ThreeJSScene(cb),
  ) {}

  /** Creates the scene on `canvas` (disposing a previous one). */
  init(canvas: HTMLCanvasElement): Promise<void> {
    this.scene?.dispose();
    const scene = this.createScene(this.callbacks);
    this.scene = scene;
    this.known.clear();
    this.shown = { activeModelId: null, textureId: null, highlight: null, correctArea: null };
    this.queue.reset();
    this.textureLoads.reset();
    this.defaultView = null;
    if (this.partsMode !== 'as-is') void scene.setPartsTextureMode(this.partsMode);
    // (#528) Disposed or replaced before its turn: the scene is not initialised at all.
    return this.queue.add(async () => this.scene === scene && scene.init(canvas));
  }

  /** Leaving the page: cancels downloads, frees the GPU; queued operations then do nothing. */
  dispose(): void {
    this.scene?.dispose();
    this.scene = null;
    this.known.clear();
    this.queue.abort();
    this.textureLoads.clear();
  }

  /**
   * The cancel button: aborts the running download and skips every queued loading operation. What is on screen stays
   * usable; nothing is downloaded for the other models concerned until {@link sync} is asked for another model or
   * version.
   */
  cancelLoading(): void {
    // Only what this cancel ends: not what leaving a model has ended before.
    const running = this.textureLoads.running();
    this.queue.cancel();
    // A file that was to take another's place: the old one does not stay as if it were current (#805).
    for (const { modelId, textureId, url, signal } of running) {
      if (signal.aborted) {
        void this.run((s) => s.dropOutdatedTexture(modelId, textureId, url, this.shown.textureId), modelId);
      }
    }
  }

  /** Aborts the loading operations of one model (running or queued); other models are untouched. */
  private abortModel(id: string): void {
    this.textureLoads.forget(id);
    this.queue.forget(id);
  }

  /** A loading operation of `modelId`: skipped when cancelled before it starts, aborted when cancelled while running. */
  private load(
    modelId: string,
    operation: (scene: ThreeJSScene, signal: AbortSignal) => Promise<unknown>,
    texture?: { id: string; url: string },
    superseded?: () => boolean,
  ) {
    const ended = texture && this.textureLoads.supersede(modelId, texture.id, texture.url);
    const { signal, release } = this.queue.scope(modelId, ended);
    const textureUrl = texture?.url;
    const record = texture && this.textureLoads.start(modelId, texture.id, texture.url, signal);
    const uncount = this.queue.count(modelId);
    return this.queue.add(
      async () => {
        let done = false;
        let fileFailed = false;
        try {
          const scene = this.scene;
          const needed = !signal.aborted && (!record || record.needed());
          if (scene && needed && (!this.queue.has(modelId) || scene.holds(modelId))) {
            await operation(scene, signal);
            done = true;
            if (textureUrl) this.callbacks.onTextureLoaded?.(textureUrl);
          }
        } catch (error) {
          fileFailed = !texture && !isAbortError(error);
          // Nothing comes in its place: the old file is the model's no more (#805).
          if (texture && !signal.aborted) {
            // Asked for again when it is chosen again (#808).
            record!.fail();
            await this.scene?.dropOutdatedTexture(modelId, texture.id, texture.url, this.shown.textureId);
          }
          throw error;
        } finally {
          release();
          // Without its file there is nothing to put the textures on. After release(), so this is no cancel of the
          // failed load; not when the model has been asked for again meanwhile. The model left like this keeps what
          // it has loaded.
          if (fileFailed && !superseded?.()) this.queue.leave(modelId);
          // Only an aborted one is asked for again: after release() nothing can abort a load that failed by itself.
          if (done) record?.arrived();
          uncount();
        }
      },
      { modelId, signal, textureUrl, superseded, together: modelId },
    );
  }

  /** The landing page stage's extra controls (#295); `null` before {@link init}. */
  getStage() {
    return this.scene?.getStage() ?? null;
  }

  getCameraActions() {
    return this.scene?.getCameraActions() ?? null;
  }

  // ---- imperative API (the old window.* bridge functions) ----

  loadModel(url: string, id: string, main: boolean, questionId: string | null) {
    return this.run((s) => s.loadModel(url, id, main, questionId), id);
  }
  /** Removes a model; its own downloads still running or queued are aborted first. */
  removeModel(id: string) {
    this.abortModel(id);
    return this.run((s) => s.removeModel(id), id);
  }
  addOtherTexture(url: string, textureId: string, modelId: string) {
    const texture = { id: textureId, url };
    // The same picture as the main texture (a quiz question): it waits for that one and takes its result.
    const first = this.textureLoads.mainOf(modelId, url);
    return this.load(
      modelId,
      async (s, signal) => {
        if (first) await first;
        await s.addOtherTexture(url, textureId, modelId, signal);
      },
      texture,
    );
  }
  removeOtherTexture(modelId: string, textureId: string) {
    this.textureLoads.end(modelId, textureId);
    return this.run((s) => s.removeOtherTexture(modelId, textureId), modelId);
  }
  addMainTexture(url: string, modelId: string) {
    const done = this.load(modelId, (s, signal) => s.addMainTexture(url, modelId, signal), { id: '', url });
    this.textureLoads.askedMain(modelId, url, done);
    return done;
  }
  removeMainTexture(modelId: string) {
    this.textureLoads.end(modelId, '');
    return this.run((s) => s.removeMainTexture(modelId), modelId);
  }
  switchToMainTexture(modelId: string) {
    this.lit = false;
    return this.run((s) => s.switchToMainTexture(modelId), modelId);
  }
  switchOtherTexture(modelId: string, textureId: string) {
    this.lit = false;
    return this.run((s) => s.switchOtherTexture(modelId, textureId), modelId);
  }
  showModel(modelId: string) {
    const show = (this.shows.get(modelId) ?? 0) + 1;
    this.shows.set(modelId, show);
    // Textures queued just before: the file is downloaded beside them, the model is drawn after them.
    const textures = this.queue.loadsQueuedFor(modelId);
    const shown = this.load(
      modelId,
      async (s, signal) => {
        await (textures ? s.showModelById(modelId, signal, textures) : s.showModelById(modelId, signal));
        this.showOwedView(s, modelId);
        // Cancelled while the file was being processed: it is on screen after all.
        if (s.holds(modelId)) this.queue.loaded(modelId);
      },
      undefined,
      () => this.shows.get(modelId) !== show,
    );
    this.queue.closeGroup(); // what is queued after a show waits for it
    return shown;
  }
  /**
   * Highlights an area; `opacity` defaults to {@link maskOpacity}. `keepView`: the same area drawn again (another
   * look or strength) leaves the camera where the user has it.
   */
  applyMaskToMainTexture(
    modelId: string,
    textureId: string | null,
    maskColor: string | null,
    opacity?: number,
    { correct = this.correct, keepView = false }: Omit<HighlightOptions, 'base'> = {},
  ) {
    // Without a main texture there is nothing to draw over: the areas texture itself, the other areas dimmed (#617).
    const model = this.known.get(modelId);
    const base = model && !model.mainTextureUrl ? 'shown' : this.highlightOn;
    this.lit = maskColor !== null || correct !== null;
    // The same area drawn again is no new request: it must not forget input since the one still waiting.
    if (!keepView) this.scene?.holdView();
    this.failedHighlight = null;
    // An area asked for now wins over a default view still owed to a model that has not been shown.
    if (maskColor !== null) this.defaultView = null;
    // A fifth argument only when there is a correct area, another base or a view to keep.
    const options: HighlightOptions = {
      ...(correct ? { correct } : {}),
      ...(base === 'shown' ? { base } : {}),
      ...(keepView ? { keepView } : {}),
    };
    const more: [HighlightOptions?] = Object.keys(options).length ? [options] : [];
    return this.run(
      (s) => s.applyMaskToMainTexture(modelId, textureId, maskColor, opacity ?? this.maskOpacity, ...more),
      modelId,
      highlightKey({ textureId, color: maskColor }, correct),
    );
  }
  /**
   * "Zaměřit oblast" (#268): flies the camera back to the highlighted area – the same focus a selection, a chapter's
   * area link or a quiz texture question flies to (target on the area's surface, mean normal, distance by its size,
   * occlusion checked); in a result without an answer the correct area. Resolves `false` when nothing is highlighted
   * or the area has no focus.
   */
  focusSelectedArea(): Promise<boolean> {
    return this.focusOn(this.shown.highlight ?? this.shown.correctArea);
  }

  /** The camera to the correct area of a result, asked for by its name (#1001). */
  focusCorrectArea(): Promise<boolean> {
    return this.focusOn(this.shown.correctArea);
  }

  private focusOn(highlight: { textureId: string; color: string } | null | undefined): Promise<boolean> {
    const modelId = this.shown.activeModelId;
    if (!modelId || !highlight) return Promise.resolve(false);
    let focused = false;
    const untouched = this.scene?.holdView();
    return this.run(async (s) => {
      // The focus settles after its highlight operation (DEVCR-268 m1): wait for it, not for a timer.
      await s.areaFocusSettled();
      // The user took the camera while it was waited for: it stays theirs (#615).
      if (!untouched?.()) return;
      focused = s.focusArea(modelId, highlight.textureId, highlight.color);
    }, modelId).then(() => focused);
  }
  /**
   * The default view of the model on screen, for the app (#615): after the switch asked for before it, so the switch
   * does not keep the direction of an area; a camera the user takes meanwhile stays theirs. When that model does not
   * get on screen (its load failed or was cancelled), the next one that does gets the view.
   */
  viewDefault(): Promise<void> {
    const modelId = this.shown.activeModelId;
    const untouched = this.scene?.holdView();
    if (!modelId || !untouched) return Promise.resolve();
    return this.run(async (s) => {
      this.defaultView = untouched;
      this.showOwedView(s, modelId);
    }, modelId);
  }
  getView(): ViewPose | null {
    return this.scene?.getView() ?? null;
  }

  /** Looks from `view` (#720), after what was asked for before; a camera the user takes meanwhile stays theirs. */
  restoreView(view: ViewPose): Promise<void> {
    const untouched = this.scene?.holdView();
    if (!untouched) return Promise.resolve();
    return this.run(async (s) => {
      await s.areaFocusSettled();
      if (untouched()) s.setView(view);
    });
  }
  /**
   * Looks from the view a picture came with (#674), counted from the middle of the model, after what was asked for
   * before; a camera the user takes meanwhile stays theirs.
   */
  showView(view: PictureView): Promise<void> {
    const untouched = this.scene?.holdView();
    if (!untouched) return Promise.resolve();
    return this.run(async (s) => {
      // Without its code the scene stays at its default view.
      // eslint-disable-next-line mish/no-dropped-rejection -- the scene stays at its default view, see above
      const code = await import('../onDemand').catch(() => null);
      const model = s.pictureSource()?.model;
      const pose = code && model ? code.scenePose(model, view) : null;
      if (pose && untouched()) s.setView(pose);
    });
  }
  private showOwedView(scene: ThreeJSScene, modelId: string): void {
    const untouched = this.defaultView;
    if (!untouched || !scene.holds(modelId)) return;
    this.defaultView = null;
    if (untouched()) scene.showDefaultView();
  }
  /**
   * The area on screen is asked for again by the user: drawn again if it could not be (#615). Another area needs no
   * call, its change is applied by {@link sync}.
   */
  retryHighlight(textureId: string, color: string): boolean {
    const { activeModelId, highlight } = this.shown;
    if (this.failedHighlight !== highlightKey({ textureId, color }, this.correct)) return false;
    if (!activeModelId || highlight?.textureId !== textureId || highlight.color !== color) return false;
    void this.applyMaskToMainTexture(activeModelId, textureId, color);
    return true;
  }
  /** Alias of {@link focusSelectedArea} (#268). */
  focusArea(): Promise<boolean> {
    return this.focusSelectedArea();
  }
  /** The focus of the last highlighted area: where the camera looks, and what hides the area if anything (#268). */
  getLastAreaFocus() {
    return this.scene?.getLastAreaFocus() ?? null;
  }
  /**
   * The anchors of the area callouts of one texture (#286): a surface point and normal per area, computed in a worker
   * once per model and texture. Waits for the operations queued so far (the model and its textures) but does not
   * join the queue itself, so a highlight never waits for it. `null`: nothing to anchor (model or texture missing,
   * failed, cancelled by `signal`).
   */
  async computeAreaAnchors(
    modelId: string,
    textureId: string,
    areas: readonly { key: string; color: string }[],
    signal?: AbortSignal,
  ): Promise<AreaAnchor[] | null> {
    const scene = this.scene;
    if (!scene) return null;
    await this.queue.tail;
    if (this.scene !== scene || signal?.aborted) return null;
    return scene.computeAreaAnchors(modelId, textureId, areas, signal);
  }
  /** Shows callouts for `anchors` of `modelId` (#286): `onFrame` gets the visible dots whenever the camera moves. */
  setCallouts(modelId: string, anchors: readonly AreaAnchor[], onFrame: (frame: CalloutFrame) => void): void {
    void this.scene?.setCallouts(modelId, anchors, onFrame);
  }
  clearCallouts(): void {
    this.scene?.clearCallouts();
  }
  /** The selected area (`areaKey`) has priority among the callouts (#286). */
  setCalloutSelected(key: string | null): void {
    this.scene?.setCalloutSelected(key);
  }
  /** Changes the highlight strength and re-applies the current highlight with it. */
  setMaskOpacity(opacity: number, current: { modelId: string; textureId: string; color: string } | null): void {
    this.maskOpacity = opacity;
    if (current) {
      void this.applyMaskToMainTexture(current.modelId, current.textureId, current.color, undefined, {
        keepView: true,
      });
    }
  }
  /**
   * How an areas texture is shown (#455): `over-main` lets the main texture show between its areas. Not queued: it is
   * a uniform of the materials on screen (no texture work), and every texture switch applies it again, so it never
   * waits for a download.
   */
  setPartsTextureMode(mode: PartsTextureMode): void {
    this.partsMode = mode;
    void this.scene?.setPartsTextureMode(mode);
  }
  setBackground(spec: BackgroundSpec) {
    return this.run((s) => s.setBackground(spec));
  }
  restoreDefaultBackground() {
    return this.run((s) => s.restoreDefaultBackground());
  }
  /**
   * A picture of the model on screen (#674), drawn off the screen once what is loading is there; the code comes when
   * first asked for. Never rejects.
   */
  takePicture(options?: PictureOptions): Promise<PictureResult> {
    const state = () => this.pictureState();
    const asked = state();
    // A code that did not arrive is asked for again by the next call.
    return unlessAborted(import('../onDemand'), options?.signal).then(
      (code) => (code === 'aborted' ? { error: code } : code.takeModelPicture(state, asked, options)),
      () => ({ error: 'failed' as const }),
    );
  }

  private pictureState() {
    const drawn = this.scene?.pictureSource() ?? null;
    const id = this.shown.activeModelId ?? drawn?.model.id;
    return {
      scene: this.scene,
      queue: this.queue.tail,
      wanted: id ? this.known.get(id) : undefined,
      drawn: drawn?.model.id === id ? drawn : null,
    };
  }

  /** Waits until every queued operation has finished. */
  idle(): Promise<void> {
    return this.queue.tail.then(() => undefined);
  }

  getDebugState(): ViewerDebugState {
    const scene = this.scene as unknown as SceneInternals | null;
    if (!scene) {
      return {
        hasInstance: false,
        currentModelId: null,
        hasCurrentModelLoader: false,
        sceneChildrenCount: 0,
        sceneContainsCurrentModelLoader: false,
      };
    }
    const current = scene.modelManager?.getCurrentModel?.() ?? null;
    const children = scene.scene?.children ?? [];
    return {
      hasInstance: true,
      currentModelId: current?.id ?? null,
      hasCurrentModelLoader: !!current?.modelLoader,
      sceneChildrenCount: children.length,
      sceneContainsCurrentModelLoader: !!current?.modelLoader && children.includes(current.modelLoader),
    };
  }

  // ---- declarative reconciliation (React props → operations) ----

  /**
   * Brings the scene to `models` + `selection`: removed models are removed (aborting their own downloads if they are
   * being loaded), new or changed ones registered, and on a switch the model left goes off the stage at once. The
   * textures of the active model are asked for (those of another one are noted), and it is shown again whenever it
   * is not the one on screen — including a model that was removed and added back with the same id
   * (mishappfrontend#77).
   */
  sync(models: readonly ViewerModel[], selection: ViewerSelection): void {
    if (!this.scene) return;
    // Before a texture taken away switches to another: the area it was under is still to be drawn again (#805).
    const wasLit = this.lit;
    const { activeModelId } = selection;
    const plan = diffModels(
      {
        known: this.known,
        shownModelId: this.shown.activeModelId,
        shownTextureId: this.shown.textureId ?? null,
        lit: this.lit,
        cancelled: this.queue,
      },
      { models, activeModelId },
    );
    for (const step of plan.steps) this.carryOut(step);
    for (const model of models) this.known.set(model.id, model);

    const nothing = { activeModelId, textureId: null, highlight: null, correctArea: null };
    if (!plan.active) {
      this.shown = nothing;
      return;
    }
    const { modelId, show } = plan.active;
    if (show) {
      void this.showModel(modelId);
      this.lit = false;
      this.shown = nothing;
    } else {
      this.shown = { ...this.shown, textureId: plan.shownTextureId };
    }
    this.syncSelection(modelId, selection, plan.replaced, wasLit);
  }

  private carryOut(step: ModelStep): void {
    switch (step.do) {
      case 'leave':
        // Its loading operations end, so a download with no answer does not hold the queue. What it has loaded
        // stays; textures still missing are asked for when it is opened again.
        this.queue.leave(step.modelId);
        this.scene?.leaveStage();
        break;
      case 'remove':
        void this.removeModel(step.modelId);
        this.known.delete(step.modelId);
        break;
      case 'register':
        void this.loadModel(step.model.url, step.model.id, !!step.model.main, step.model.questionId ?? null);
        break;
      case 'want':
        this.wantTexture(step);
        break;
      case 'dropTexture':
        void (step.textureId
          ? this.removeOtherTexture(step.modelId, step.textureId)
          : this.removeMainTexture(step.modelId));
        break;
      case 'showMainTexture':
        void this.switchToMainTexture(step.modelId);
        break;
      case 'loadMissing':
        for (const file of this.textureLoads.missing(step.modelId)) {
          this.wantTexture({ modelId: step.modelId, ...file, now: true });
        }
    }
  }

  /** A texture of the model on screen is downloaded now, one of another model when that is opened. */
  private wantTexture(file: { modelId: string; textureId: string; url: string; now: boolean }): void {
    const { modelId, textureId, url, now } = file;
    if (!now) this.textureLoads.note(modelId, textureId, url);
    else if (textureId) void this.addOtherTexture(url, textureId, modelId);
    else void this.addMainTexture(url, modelId);
  }

  private syncSelection(
    modelId: string,
    selection: ViewerSelection,
    replaced: ReadonlySet<string>,
    wasLit: boolean,
  ): void {
    const stalled = this.textureLoads.stalled(modelId);
    const plan = planSelection(
      { modelId, shown: this.shown, models: this.known, wasLit, replaced, stalled },
      selection,
    );
    const { correctArea } = plan.shown;
    this.correct = correctArea;
    if (plan.reload) this.wantTexture({ modelId, ...plan.reload, now: true });
    this.highlightOn = plan.highlightOn;
    if (plan.act?.do === 'draw') {
      const { act } = plan;
      void this.applyMaskToMainTexture(modelId, act.textureId, act.color, undefined, {
        correct: correctArea,
        keepView: act.keepView,
      });
    } else if (plan.act) {
      const next = plan.act.textureId;
      void (next ? this.switchOtherTexture(modelId, next) : this.switchToMainTexture(modelId));
    }
    this.shown = plan.shown;
  }

  private run(
    operation: (scene: ThreeJSScene) => Promise<unknown>,
    modelId: string | null = null,
    highlight?: string,
  ): Promise<void> {
    return this.queue.add(
      async () => {
        const scene = this.scene;
        if (scene) await operation(scene);
      },
      { modelId, highlight },
    );
  }

  private report(error: unknown, about: QueuedOperation): void {
    const { modelId = null, signal, textureUrl, superseded, highlight } = about;
    if (highlight) this.failedHighlight = highlight;
    if (this.callbacks.quietErrors) console.debug('3D viewer operation failed:', error);
    else console.error('3D viewer operation failed:', error);
    const context = { modelId, stale: signal?.aborted || undefined, textureUrl };
    this.callbacks.onError?.(error, { ...context, superseded: superseded?.() || undefined, highlight });
  }
}
