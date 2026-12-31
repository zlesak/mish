import type { AreaAnchor } from './areaAnchors';
import type { CalloutFrame } from './CalloutTracker';
import { isAbortError, linkSignals, unlessAborted } from './download';
import { ThreeJSScene, type ViewPose } from './ThreeJSScene';
import type {
  HighlightBase,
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

const sameTextures = (a: readonly ViewerTexture[] = [], b: readonly ViewerTexture[] = []) =>
  a.length === b.length && a.every((t, i) => t.id === b[i]?.id && t.url === b[i]?.url);

const fileKey = (modelId: string, textureId: string) => `${modelId}\n${textureId}`;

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
  private queue: Promise<unknown> = Promise.resolve();
  private known = new Map<string, ViewerModel>();
  private shown: ViewerSelection = { activeModelId: null, textureId: null, highlight: null, correctArea: null };
  /** The correct area as of the last mask applied (it is part of every re-applied highlight). */
  private correct: { textureId: string; color: string } | null = null;
  /** An area is what was asked for last: a highlight is on screen, not a texture chosen since (#805). */
  private lit = false;
  /** Where highlights are drawn, as of the last selection (#251). */
  private highlightOn: HighlightBase = 'main';
  /**
   * Cancel scopes (DEVCR-V3 F1). Each model's loading operations (textures, display) carry the signal of that model
   * and of the current load generation: removing a model aborts only its own operations, the cancel button aborts the
   * running one and skips the rest of the queued loads – nothing else.
   */
  private modelAborts = new Map<string, AbortController>();
  private generation = new AbortController();
  /** Models with loading operations queued or running, per number of operations. */
  private pendingLoads = new Map<string, number>();
  /**
   * Models whose loading was cancelled: nothing more is downloaded for one that is not in the scene, until another model
   * or version is asked for.
   */
  private cancelled = new Set<string>();
  /**
   * Textures not loaded yet, per model and texture id (`''` = main). No `signal`: not asked for, its model has not been
   * on screen; an aborted one: see {@link leaveModel}. `wanted` stays when it is asked for again, not when the
   * texture was removed in between.
   */
  private textureLoads = new Map<
    string,
    Map<string, { url: string; signal?: AbortSignal; wanted: object; failed?: boolean }>
  >();
  /** The main texture asked for last, per model. */
  private mainLoads = new Map<string, { url: string; done: Promise<void> }>();
  /** The load asked for last, per texture: a new file ends the one of the old. */
  private readonly fileLoads = new Map<string, { url: string; ended: AbortController }>();
  /** The loads queued last, of one model: they run side by side, and what comes after waits for all of them. */
  private together: { modelId: string; after: Promise<unknown>; end: Promise<unknown> } | null = null;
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
    this.generation = new AbortController();
    this.modelAborts.clear();
    this.pendingLoads.clear();
    this.cancelled.clear();
    this.textureLoads.clear();
    this.defaultView = null;
    if (this.partsMode !== 'as-is') void scene.setPartsTextureMode(this.partsMode);
    // (#528) Disposed or replaced before its turn: the scene is not initialised at all.
    return this.enqueue(async () => this.scene === scene && scene.init(canvas));
  }

  /** Leaving the page: cancels downloads, frees the GPU; queued operations then do nothing. */
  dispose(): void {
    this.scene?.dispose();
    this.scene = null;
    this.known.clear();
    this.generation.abort();
    this.modelAborts.clear();
    this.textureLoads.clear();
    this.fileLoads.clear();
  }

  /**
   * The cancel button: aborts the running download and skips every queued loading operation. What is on screen stays
   * usable; nothing is downloaded for the other models concerned until {@link sync} is asked for another model or
   * version.
   */
  cancelLoading(): void {
    // Only what this cancel ends: not what leaving a model has ended before.
    const running = [...this.textureLoads].flatMap(([id, loads]) =>
      [...loads].filter(([, load]) => load.signal?.aborted === false).map((entry) => [id, ...entry] as const),
    );
    this.generation.abort();
    this.generation = new AbortController();
    for (const id of this.pendingLoads.keys()) this.cancelled.add(id);
    // A file that was to take another's place: the old one does not stay as if it were current (#805).
    for (const [id, textureId, { url, signal }] of running) {
      if (signal?.aborted) void this.run((s) => s.dropOutdatedTexture(id, textureId, url, this.shown.textureId), id);
    }
  }

  /** Aborts the loading operations of one model (running or queued); other models are untouched. */
  private abortModel(id: string): void {
    for (const key of this.fileLoads.keys()) if (key.startsWith(`${id}\n`)) this.fileLoads.delete(key);
    this.modelAborts.get(id)?.abort();
    this.modelAborts.delete(id);
    this.cancelled.delete(id);
    this.textureLoads.delete(id);
  }

  /**
   * The model on screen is left for another one: its loading operations end, so a download with no answer does not
   * hold the queue. What it has loaded stays; textures still missing are asked for when it is opened again.
   * (Textures of a model not on screen are not asked for at all, so they never hold it.)
   */
  private leaveModel(id: string): void {
    this.modelAborts.get(id)?.abort();
    this.modelAborts.delete(id);
  }

  private loadSignal(modelId: string, ended?: AbortSignal) {
    let controller = this.modelAborts.get(modelId);
    if (!controller) {
      controller = new AbortController();
      this.modelAborts.set(modelId, controller);
    }
    return linkSignals(controller.signal, this.generation.signal, ended);
  }

  /** A loading operation of `modelId`: skipped when cancelled before it starts, aborted when cancelled while running. */
  private load(
    modelId: string,
    operation: (scene: ThreeJSScene, signal: AbortSignal) => Promise<unknown>,
    texture?: { id: string; url: string },
    superseded?: () => boolean,
  ) {
    // Loads run side by side: the download of an earlier file of this texture must not land after this one (#805).
    let ended: AbortSignal | undefined;
    if (texture) {
      const key = fileKey(modelId, texture.id);
      let last = this.fileLoads.get(key);
      if (last?.url !== texture.url) {
        last?.ended.abort();
        this.fileLoads.set(key, (last = { url: texture.url, ended: new AbortController() }));
      }
      ended = last.ended.signal;
    }
    const { signal, release } = this.loadSignal(modelId, ended);
    const textureUrl = texture?.url;
    const loads = texture && this.loadsOf(modelId);
    const known = texture && loads?.get(texture.id);
    const wanted = known && known.url === textureUrl ? known.wanted : {};
    if (texture) loads?.set(texture.id, { url: texture.url, signal, wanted });
    this.pendingLoads.set(modelId, (this.pendingLoads.get(modelId) ?? 0) + 1);
    return this.enqueue(
      async () => {
        let done = false;
        let fileFailed = false;
        // A requeued texture whose first load arrived after all has nothing left to do.
        const needed = () => !texture || loads?.has(texture.id);
        try {
          const scene = this.scene;
          if (scene && !signal.aborted && needed() && (!this.cancelled.has(modelId) || scene.holds(modelId))) {
            await operation(scene, signal);
            done = true;
            if (textureUrl) this.callbacks.onTextureLoaded?.(textureUrl);
          }
        } catch (error) {
          fileFailed = !texture && !isAbortError(error);
          // Nothing comes in its place: the old file is the model's no more (#805).
          if (texture && !signal.aborted) {
            // Asked for again when it is chosen again (#808).
            const record = loads!.get(texture.id);
            if (record) record.failed = true;
            await this.scene?.dropOutdatedTexture(modelId, texture.id, texture.url, this.shown.textureId);
          }
          throw error;
        } finally {
          release();
          // Without its file there is nothing to put the textures on. After release(), so this is no cancel of the
          // failed load; not when the model has been asked for again meanwhile.
          if (fileFailed && !superseded?.()) this.leaveModel(modelId);
          // Only an aborted one is asked for again: after release() nothing can abort a load that failed by itself.
          if (done && texture && loads?.get(texture.id)?.wanted === wanted) loads.delete(texture.id);
          const left = (this.pendingLoads.get(modelId) ?? 1) - 1;
          if (left > 0) this.pendingLoads.set(modelId, left);
          else this.pendingLoads.delete(modelId);
        }
      },
      modelId,
      signal,
      textureUrl,
      superseded,
      undefined,
      modelId,
    );
  }

  /** A texture taken off the model: the download of its file is over, and nothing waits for it. */
  private endFileLoad(modelId: string, textureId: string): void {
    const key = fileKey(modelId, textureId);
    this.fileLoads.get(key)?.ended.abort();
    this.fileLoads.delete(key);
    this.textureLoads.get(modelId)?.delete(textureId);
  }

  private loadsOf(modelId: string) {
    let loads = this.textureLoads.get(modelId);
    if (!loads) this.textureLoads.set(modelId, (loads = new Map()));
    return loads;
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
    const main = this.mainLoads.get(modelId);
    const first = main?.url === url ? main.done : undefined;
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
    this.endFileLoad(modelId, textureId);
    return this.run((s) => s.removeOtherTexture(modelId, textureId), modelId);
  }
  addMainTexture(url: string, modelId: string) {
    const done = this.load(modelId, (s, signal) => s.addMainTexture(url, modelId, signal), { id: '', url });
    this.mainLoads.set(modelId, { url, done });
    return done;
  }
  removeMainTexture(modelId: string) {
    this.endFileLoad(modelId, '');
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
    const textures = this.together?.modelId === modelId && this.together.end === this.queue ? this.queue : undefined;
    const shown = this.load(
      modelId,
      async (s, signal) => {
        await (textures ? s.showModelById(modelId, signal, textures) : s.showModelById(modelId, signal));
        this.showOwedView(s, modelId);
        // Cancelled while the file was being processed: it is on screen after all.
        if (s.holds(modelId)) this.cancelled.delete(modelId);
      },
      undefined,
      () => this.shows.get(modelId) !== show,
    );
    this.together = null; // what is queued after a show waits for it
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
    correct: { textureId: string; color: string } | null = this.correct,
    keepView = false,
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
    return this.run(
      (s) =>
        // The fifth (sixth) argument only when there is a correct area (another base), so the call of every other
        // host is unchanged.
        keepView
          ? s.applyMaskToMainTexture(modelId, textureId, maskColor, opacity ?? this.maskOpacity, correct, base, true)
          : base === 'shown'
            ? s.applyMaskToMainTexture(modelId, textureId, maskColor, opacity ?? this.maskOpacity, correct, base)
            : correct
              ? s.applyMaskToMainTexture(modelId, textureId, maskColor, opacity ?? this.maskOpacity, correct)
              : s.applyMaskToMainTexture(modelId, textureId, maskColor, opacity ?? this.maskOpacity),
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
    await this.queue;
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
      void this.applyMaskToMainTexture(
        current.modelId,
        current.textureId,
        current.color,
        undefined,
        this.correct,
        true,
      );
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
      queue: this.queue,
      wanted: id ? this.known.get(id) : undefined,
      drawn: drawn?.model.id === id ? drawn : null,
    };
  }

  /** Waits until every queued operation has finished. */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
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
    const next = new Map(models.map((m) => [m.id, m]));
    let activeChanged = false;
    /** The textures of the model on screen that a new file takes the place of (`''` = main). */
    const replaced = new Set<string>();
    // Before a texture taken away switches to another: the area it was under is still to be drawn again (#805).
    const wasLit = this.lit;
    // Asking for another model ends the cancel: the cancelled ones are loaded from the start.
    const switched = selection.activeModelId !== this.shown.activeModelId;
    if (switched && this.shown.activeModelId) {
      this.leaveModel(this.shown.activeModelId);
      this.scene.leaveStage();
    }

    for (const [id, previous] of this.known) {
      const model = next.get(id);
      const same = model && model.url === previous.url && (model.version ?? null) === (previous.version ?? null);
      if (same && !(switched && this.cancelled.has(id))) continue;
      void this.removeModel(id);
      this.known.delete(id);
    }

    for (const model of models) {
      const previous = this.known.get(model.id);
      if (!previous) {
        void this.loadModel(model.url, model.id, !!model.main, model.questionId ?? null);
        const now = model.id === selection.activeModelId;
        if (model.mainTextureUrl) this.wantTexture(model.id, '', model.mainTextureUrl, now);
        for (const t of model.textures ?? []) this.wantTexture(model.id, t.id, t.url, now);
        // A model added back under the id on screen (removed in this or an earlier update) must be shown again.
        if (this.shown.activeModelId === model.id) activeChanged = true;
      } else {
        this.syncTextures(previous, model, model.id === selection.activeModelId, switched, replaced);
        if (switched && model.id === selection.activeModelId) this.loadMissingTextures(model.id);
      }
      this.known.set(model.id, model);
    }

    const { activeModelId } = selection;
    if (activeModelId && next.has(activeModelId) && (activeChanged || activeModelId !== this.shown.activeModelId)) {
      void this.showModel(activeModelId);
      this.lit = false;
      this.shown = { activeModelId, textureId: null, highlight: null, correctArea: null };
    } else if (!activeModelId || !next.has(activeModelId)) {
      this.shown = { activeModelId, textureId: null, highlight: null, correctArea: null };
      return;
    }

    this.syncSelection(activeModelId, selection, replaced, wasLit);
  }

  private syncTextures(
    previous: ViewerModel,
    model: ViewerModel,
    active: boolean,
    switched: boolean,
    replaced: Set<string>,
  ): void {
    if ((previous.mainTextureUrl ?? null) !== (model.mainTextureUrl ?? null)) {
      // A new one takes the old one's place when it arrives, so the model keeps its picture until then.
      if (model.mainTextureUrl) this.wantTexture(model.id, '', model.mainTextureUrl, active);
      else void this.removeMainTexture(model.id);
      if (this.shown.activeModelId === model.id) {
        // A highlight stays on screen until it is drawn over the new one (#805).
        if (!model.mainTextureUrl || !this.lit) {
          void this.switchToMainTexture(model.id);
          // The selection is asked for again once the new one is there.
          this.shown = { ...this.shown, textureId: null };
        }
        // A highlight is drawn over it (#787).
        replaced.add('');
      }
    }
    if (sameTextures(previous.textures, model.textures)) return;
    const nextIds = new Map((model.textures ?? []).map((t) => [t.id, t]));
    for (const t of previous.textures ?? []) {
      if (nextIds.get(t.id)?.url === t.url) continue;
      // On screen, the new file takes the old one's place when it arrives, so the old one stays until then (#805).
      const stays = active && !switched && nextIds.has(t.id);
      if (!stays) void this.removeOtherTexture(model.id, t.id);
      // A new file under the same id is highlighted again (#787).
      if (nextIds.has(t.id) && this.shown.activeModelId === model.id) {
        replaced.add(t.id);
        // Chosen again once the new one is there: a failed one before it left the main texture on screen (#805).
        if (this.shown.textureId === t.id && !this.lit) this.shown = { ...this.shown, textureId: null };
      }
    }
    const prevIds = new Map((previous.textures ?? []).map((t) => [t.id, t]));
    for (const t of model.textures ?? []) {
      if (prevIds.get(t.id)?.url !== t.url) this.wantTexture(model.id, t.id, t.url, active);
    }
  }

  /** A texture of the model on screen is downloaded now, one of another model when that is opened. */
  private wantTexture(modelId: string, textureId: string, url: string, now: boolean): void {
    if (!now) this.loadsOf(modelId).set(textureId, { url, wanted: {} });
    else if (textureId) void this.addOtherTexture(url, textureId, modelId);
    else void this.addMainTexture(url, modelId);
  }

  /** The textures of a model being opened that were not asked for yet, or were cut off when it was left. */
  private loadMissingTextures(modelId: string): void {
    for (const [textureId, { url, signal }] of this.textureLoads.get(modelId) ?? []) {
      if (!signal || signal.aborted) this.wantTexture(modelId, textureId, url, true);
    }
  }

  /**
   * #476: an area whose mask texture belongs to another model (a selection kept over a model switch) is no area of
   * this one: the scene is not asked for it, which would log "Mask texture not found". A texture no model declares
   * still goes to the scene, which reports it.
   */
  private onModel<T extends { textureId: string }>(modelId: string, area: T | null | undefined): T | null {
    const has = (model?: ViewerModel) => !!model?.textures?.some((t) => t.id === area?.textureId);
    return area && (has(this.known.get(modelId)) || ![...this.known.values()].some(has)) ? area : null;
  }

  private syncSelection(
    modelId: string,
    selection: ViewerSelection,
    replaced: ReadonlySet<string>,
    wasLit: boolean,
  ): void {
    const textureId = selection.textureId ?? null;
    const highlight = this.onModel(modelId, selection.highlight);
    const previousHighlight = this.shown.highlight ?? null;
    const highlightChanged =
      highlight?.textureId !== previousHighlight?.textureId || highlight?.color !== previousHighlight?.color;
    const correct = this.onModel(modelId, selection.correctArea);
    const previousCorrect = this.shown.correctArea ?? null;
    const correctChanged =
      correct?.textureId !== previousCorrect?.textureId || correct?.color !== previousCorrect?.color;
    this.correct = correct;
    // A texture whose load was cancelled or failed is asked for again when it is chosen again (#805, #808).
    if (textureId !== (this.shown.textureId ?? null)) {
      const load = this.textureLoads.get(modelId)?.get(textureId ?? '');
      if (load?.signal?.aborted || load?.failed) this.wantTexture(modelId, textureId ?? '', load.url, true);
    }
    this.highlightOn = selection.highlightOn ?? 'main';

    // Without a main texture the area is drawn on its areas texture or on the file's own look: a switch between the
    // two draws it again (#617). Another texture is shown as it is.
    const redraw =
      !!highlight &&
      !this.known.get(modelId)?.mainTextureUrl &&
      textureId !== (this.shown.textureId ?? null) &&
      (textureId === null || textureId === highlight.textureId);

    // A new file of what an area is drawn on, or of its colours, draws it again (#787).
    const fromNewFile = (area: typeof highlight | typeof correct) =>
      !!area && (replaced.has('') || replaced.has(area.textureId));
    const refreshed = wasLit && (fromNewFile(highlight) || fromNewFile(correct));
    // The same area again: the camera stays where the user has it.
    const keepView = (redraw && !highlightChanged) || (refreshed && !highlightChanged && !correctChanged);

    if (redraw || refreshed || (highlight && highlightChanged) || (correct && (correctChanged || highlightChanged))) {
      void this.applyMaskToMainTexture(
        modelId,
        highlight?.textureId ?? null,
        highlight?.color ?? null,
        undefined,
        correct,
        // Only a redraw of the same area asks for it, so every other call is as it was.
        ...(keepView ? [true] : []),
      );
    } else if (
      (!highlight && previousHighlight) ||
      (!correct && previousCorrect) ||
      textureId !== (this.shown.textureId ?? null)
    ) {
      void (textureId ? this.switchOtherTexture(modelId, textureId) : this.switchToMainTexture(modelId));
    }
    this.shown = { activeModelId: modelId, textureId, highlight, correctArea: correct };
  }

  private run(
    operation: (scene: ThreeJSScene) => Promise<unknown>,
    modelId: string | null = null,
    highlight?: string,
  ): Promise<void> {
    return this.enqueue(
      async () => {
        const scene = this.scene;
        if (scene) await operation(scene);
      },
      modelId,
      undefined,
      undefined,
      undefined,
      highlight,
    );
  }

  private enqueue(
    operation: () => Promise<unknown>,
    modelId: string | null = null,
    signal?: AbortSignal,
    textureUrl?: string,
    superseded?: () => boolean,
    highlight?: string,
    together?: string,
  ): Promise<void> {
    // The loads of one model run side by side.
    const joins = together && this.together?.modelId === together && this.together.end === this.queue;
    const after = joins ? this.together!.after : this.queue;
    const next = after.then(operation).then(
      () => undefined,
      (error: unknown) => {
        if (isAbortError(error)) return;
        if (highlight) this.failedHighlight = highlight;
        if (this.callbacks.quietErrors) console.debug('3D viewer operation failed:', error);
        else console.error('3D viewer operation failed:', error);
        const context = { modelId, stale: signal?.aborted || undefined, textureUrl };
        this.callbacks.onError?.(error, { ...context, superseded: superseded?.() || undefined, highlight });
      },
    );
    this.queue = together ? Promise.all([this.queue, next]) : next;
    if (together) this.together = { modelId: together, after, end: this.queue };
    return next;
  }
}
