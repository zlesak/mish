import type * as THREE from 'three';
import type { AreaAnchor } from './areaAnchors';
import type { AreaIdLayer, AreaIdPass } from './AreaIdPass';
import type { CalloutFrame, CalloutTracker } from './CalloutTracker';
import type { Model } from './Model';
import type { TextureManager } from './TextureManager';

/** What the callouts need from whoever draws the scene. */
export interface CalloutDeps {
  /** `null` while there is no scene to draw them on: nothing is tracked then. */
  camera: () => THREE.PerspectiveCamera | null;
  renderer: () => THREE.WebGLRenderer | null;
  /** The model on screen. */
  model: () => Model | null;
  findModel: (modelId: string) => Model | null;
  textures: () => Pick<TextureManager, 'areaIndex' | 'computeAreaAnchors' | 'hexToRgb'>;
  /** Runs `operation` with a signal aborted by the scene's end or by `signal`. */
  withSignal: <T>(signal: AbortSignal | undefined, operation: (linked: AbortSignal) => Promise<T>) => Promise<T>;
  /** Starts the render loop, unless it runs: the tracking needs its frames. */
  start: () => void;
  /** The callouts' code (./calloutRuntime.ts). */
  load: () => Promise<typeof import('./calloutRuntime')>;
}

/** The area callouts of one scene (#286): their anchors, the tracking of one model's dots and the selected area. */
export class CalloutController {
  /** The tracker exists while a host asked for callouts, for the anchors of one model. */
  private tracked: {
    tracker: CalloutTracker;
    modelId: string;
    anchors: readonly AreaAnchor[];
    applied: readonly AreaAnchor[] | null;
    /** The area-ID pass (#453), made on first use; `null` also when there is nothing to draw it with. */
    pass: AreaIdPass | null;
  } | null = null;
  private selected: string | null = null;
  /**
   * The callouts' code (#453: the tracker and the area-ID pass, ./calloutRuntime.ts), loaded only once callouts are
   * asked for: a scene without them (quizzes, the plain viewer) does not download it. The load starts with the anchors'
   * computation, so it is there by the time they are.
   */
  private code: Promise<typeof import('./calloutRuntime') | null> | null = null;
  /** Counts {@link track} / {@link clear}: a tracking whose code arrives after a newer call is dropped. */
  private ticket = 0;
  private disposed = false;

  constructor(private readonly deps: CalloutDeps) {}

  private loadCode(): Promise<typeof import('./calloutRuntime') | null> {
    this.code ??= this.deps.load().catch((error: unknown) => {
      // (offline, a new release replaced the chunk) No callouts this time; the next request tries again.
      console.warn('Area callouts: their code could not be loaded:', error);
      this.code = null;
      return null;
    });
    return this.code;
  }

  /**
   * The anchors of the area callouts of one texture (#286), computed in a worker and cached per model and texture.
   * `null`: the model or texture is not there (yet), it failed or was cancelled. `signal` cancels the computation.
   */
  async computeAnchors(
    modelId: string,
    textureId: string,
    areas: readonly { key: string; color: string }[],
    signal?: AbortSignal,
  ): Promise<AreaAnchor[] | null> {
    const model = this.deps.findModel(modelId);
    if (!model || this.disposed) return null;
    // The anchors are asked for only by the callouts: their code loads meanwhile.
    void this.loadCode();
    return this.deps.withSignal(signal, (linked) => {
      const textures = this.deps.textures();
      return textures.computeAreaAnchors(
        model,
        textureId,
        areas.map((area) => ({ key: area.key, color: textures.hexToRgb(area.color) })),
        linked,
      );
    });
  }

  /**
   * Starts tracking the callouts of `modelId` (#286): every frame in which the camera or the canvas changed, `onFrame`
   * gets the visible dots in canvas pixels (see {@link CalloutTracker}). Replaces a previous tracking. Resolves once the
   * tracking runs (its code is loaded on demand, #453); a newer call, {@link clear} or dispose meanwhile wins.
   */
  async track(modelId: string, anchors: readonly AreaAnchor[], onFrame: (frame: CalloutFrame) => void): Promise<void> {
    const camera = this.deps.camera();
    const renderer = this.deps.renderer();
    if (!camera || !renderer || this.disposed) return;
    const ticket = ++this.ticket;
    const code = await this.loadCode();
    if (!code || ticket !== this.ticket || this.disposed) return;
    const size = () => ({ width: renderer.domElement.clientWidth, height: renderer.domElement.clientHeight });
    const tracker = new code.CalloutTracker(
      {
        camera,
        size,
        visible: async () => {
          const record = this.tracked;
          const model = this.deps.model();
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
          return result ? code.visibleAreas(result, undefined, this.selected) : null;
        },
      },
      onFrame,
    );
    tracker.setSelected(this.selected);
    this.drop();
    this.tracked = { tracker, modelId, anchors, applied: null, pass: null };
    this.deps.start();
  }

  /** The textures of the anchors with their area-index images (#453): the layers of the area-ID pass. */
  private areaIdLayers(model: Model, anchors: readonly AreaAnchor[]): AreaIdLayer[] {
    const names = [...new Set(anchors.flatMap((anchor) => (anchor.texture ? [anchor.texture] : [])))];
    const sampling = model.uvSampling();
    return names.flatMap((texture) => {
      const index = this.deps.textures().areaIndex(model, texture);
      return index ? [{ index, sampling }] : [];
    });
  }

  /** The tracking's pending pass is dropped and its GPU memory freed. */
  private drop(): void {
    this.tracked?.tracker.cancel();
    this.tracked?.pass?.dispose();
  }

  /**
   * Once per frame: the callouts follow the camera; they are shown only while their model is the one on screen.
   *
   * @returns whether they wait for another frame (the camera rests before the area-ID pass)
   */
  update(): boolean {
    const tracked = this.tracked;
    if (!tracked) return false;
    const active = this.deps.model()?.id === tracked.modelId;
    const wanted = active ? tracked.anchors : null;
    if (wanted !== tracked.applied) {
      tracked.applied = wanted;
      tracked.tracker.setAnchors(wanted);
    }
    return tracked.tracker.update();
  }

  /** Stops the callouts: the last frame is empty. */
  clear(): void {
    this.ticket++;
    if (!this.tracked) return;
    this.tracked.tracker.setAnchors(null);
    this.tracked.tracker.update();
    this.drop();
    this.tracked = null;
  }

  /** The selected area has priority among the callouts (#286); kept for a later tracking. */
  select(key: string | null): void {
    this.selected = key;
    if (!this.tracked) return;
    this.tracked.tracker.setSelected(key);
    this.deps.start();
  }

  /** The scene ends: no frame goes out any more and nothing starts. */
  dispose(): void {
    this.disposed = true;
    this.drop();
    this.tracked = null;
  }
}
