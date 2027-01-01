/** A texture file not loaded yet. No `signal`: not asked for, its model has not been on screen. */
interface TextureLoad {
  url: string;
  /** Aborted: see {@link LoadQueue.leave}. */
  signal?: AbortSignal;
  /** Stays when the file is asked for again, not when the texture was removed in between. */
  wanted: object;
  failed?: boolean;
}

const fileKey = (modelId: string, textureId: string) => `${modelId}\n${textureId}`;

/** The texture files asked for, per model and texture id (`''` = main). */
export class TextureLoads {
  private byModel = new Map<string, Map<string, TextureLoad>>();
  /** The file asked for last, per texture: a new one ends the load of the old. */
  private readonly files = new Map<string, { url: string; ended: AbortController }>();
  /** The main texture asked for last, per model. */
  private readonly mains = new Map<string, { url: string; done: Promise<void> }>();

  private of(modelId: string) {
    let loads = this.byModel.get(modelId);
    if (!loads) this.byModel.set(modelId, (loads = new Map()));
    return loads;
  }

  /** A file to be asked for when its model is opened. */
  note(modelId: string, textureId: string, url: string): void {
    this.of(modelId).set(textureId, { url, wanted: {} });
  }

  /**
   * Loads run side by side: the download of an earlier file of this texture must not land after this one (#805).
   *
   * @returns the signal that ends the load of `url`
   */
  supersede(modelId: string, textureId: string, url: string): AbortSignal {
    const key = fileKey(modelId, textureId);
    let last = this.files.get(key);
    if (last?.url !== url) {
      last?.ended.abort();
      this.files.set(key, (last = { url, ended: new AbortController() }));
    }
    return last.ended.signal;
  }

  /** A load has been queued; the handle tells what has become of it. */
  start(modelId: string, textureId: string, url: string, signal: AbortSignal) {
    const loads = this.of(modelId);
    const known = loads.get(textureId);
    const wanted = known && known.url === url ? known.wanted : {};
    loads.set(textureId, { url, signal, wanted });
    return {
      /** A requeued texture whose first load arrived after all has nothing left to do. */
      needed: () => loads.has(textureId),
      fail: () => {
        const record = loads.get(textureId);
        if (record) record.failed = true;
      },
      arrived: () => {
        if (loads.get(textureId)?.wanted === wanted) loads.delete(textureId);
      },
    };
  }

  /** A texture taken off the model: the download of its file is over, and nothing waits for it. */
  end(modelId: string, textureId: string): void {
    const key = fileKey(modelId, textureId);
    this.files.get(key)?.ended.abort();
    this.files.delete(key);
    this.byModel.get(modelId)?.delete(textureId);
  }

  forget(modelId: string): void {
    for (const key of this.files.keys()) if (key.startsWith(`${modelId}\n`)) this.files.delete(key);
    this.byModel.delete(modelId);
  }

  /** The loads asked for and not aborted. */
  running() {
    return [...this.byModel].flatMap(([modelId, loads]) =>
      [...loads].flatMap(([textureId, { url, signal }]) =>
        signal?.aborted === false ? [{ modelId, textureId, url, signal }] : [],
      ),
    );
  }

  /** The files of a model that were not asked for yet, or were cut off. */
  missing(modelId: string) {
    return [...(this.byModel.get(modelId) ?? [])].flatMap(([textureId, { url, signal }]) =>
      !signal || signal.aborted ? [{ textureId, url }] : [],
    );
  }

  /** The files of a model whose load was cancelled or failed, by texture id. */
  stalled(modelId: string): Map<string, string> {
    return new Map(
      [...(this.byModel.get(modelId) ?? [])].flatMap(([textureId, load]) =>
        load.signal?.aborted || load.failed ? [[textureId, load.url] as const] : [],
      ),
    );
  }

  askedMain(modelId: string, url: string, done: Promise<void>): void {
    this.mains.set(modelId, { url, done });
  }

  /** The load of `url` as the main texture of the model, when it was the one asked for last. */
  mainOf(modelId: string, url: string): Promise<void> | undefined {
    const main = this.mains.get(modelId);
    return main?.url === url ? main.done : undefined;
  }

  /** A new scene: nothing is missing. */
  reset(): void {
    this.byModel.clear();
  }

  clear(): void {
    this.byModel.clear();
    this.files.clear();
  }
}
