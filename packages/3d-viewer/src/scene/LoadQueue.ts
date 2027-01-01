import { isAbortError, linkSignals } from './download';

/** What a queued operation is about, for the report of its failure. */
export interface QueuedOperation {
  modelId?: string | null;
  signal?: AbortSignal;
  textureUrl?: string;
  superseded?: () => boolean;
  highlight?: string;
  /** The loads of this model run side by side. */
  together?: string;
}

/**
 * Runs operations one after another and holds the cancel scopes of the loading ones (DEVCR-V3 F1). A failed operation
 * does not stop the queue; a cancelled one is not reported.
 */
export class LoadQueue {
  private last: Promise<unknown> = Promise.resolve();
  /** The loads queued last, of one model: they run side by side, and what comes after waits for all of them. */
  private group: { modelId: string; after: Promise<unknown>; end: Promise<unknown> } | null = null;
  /**
   * Each model's loading operations (textures, display) carry the signal of that model and of the current load
   * generation: removing a model aborts only its own operations, the cancel button aborts the running one and skips
   * the rest of the queued loads – nothing else.
   */
  private modelAborts = new Map<string, AbortController>();
  private generation = new AbortController();
  /** Models with loading operations queued or running, per number of operations. */
  private pending = new Map<string, number>();
  /**
   * Models whose loading was cancelled: nothing more is downloaded for one that is not in the scene, until another model
   * or version is asked for.
   */
  private cancelled = new Set<string>();

  constructor(private readonly failed: (error: unknown, about: QueuedOperation) => void) {}

  /** Settles when everything queued so far has finished. */
  get tail(): Promise<unknown> {
    return this.last;
  }

  add(operation: () => Promise<unknown>, about: QueuedOperation = {}): Promise<void> {
    const { together } = about;
    const joins = together && this.group?.modelId === together && this.group.end === this.last;
    const after = joins ? this.group!.after : this.last;
    const next = after.then(operation).then(
      () => undefined,
      (error: unknown) => {
        if (!isAbortError(error)) this.failed(error, about);
      },
    );
    this.last = together ? Promise.all([this.last, next]) : next;
    if (together) this.group = { modelId: together, after, end: this.last };
    return next;
  }

  /** The loads of `modelId` queued last, when nothing else was queued since. */
  loadsQueuedFor(modelId: string): Promise<unknown> | undefined {
    return this.group?.modelId === modelId && this.group.end === this.last ? this.last : undefined;
  }

  /** What is queued from here on waits for the loads before it. */
  closeGroup(): void {
    this.group = null;
  }

  /** The signal of one loading operation; `release` it when the operation is over. */
  scope(modelId: string, ended?: AbortSignal) {
    let controller = this.modelAborts.get(modelId);
    if (!controller) {
      controller = new AbortController();
      this.modelAborts.set(modelId, controller);
    }
    return linkSignals(controller.signal, this.generation.signal, ended);
  }

  /** Counts a loading operation of `modelId` until the returned function is called. */
  count(modelId: string): () => void {
    this.pending.set(modelId, (this.pending.get(modelId) ?? 0) + 1);
    return () => {
      const left = (this.pending.get(modelId) ?? 1) - 1;
      if (left > 0) this.pending.set(modelId, left);
      else this.pending.delete(modelId);
    };
  }

  /** The loading operations of one model end, running or queued. */
  leave(modelId: string): void {
    this.modelAborts.get(modelId)?.abort();
    this.modelAborts.delete(modelId);
  }

  /** {@link leave}, and a cancel of the model is forgotten. */
  forget(modelId: string): void {
    this.leave(modelId);
    this.cancelled.delete(modelId);
  }

  /** The cancel button: every loading operation queued or running ends. */
  cancel(): void {
    this.generation.abort();
    this.generation = new AbortController();
    for (const id of this.pending.keys()) this.cancelled.add(id);
  }

  has(modelId: string): boolean {
    return this.cancelled.has(modelId);
  }

  loaded(modelId: string): void {
    this.cancelled.delete(modelId);
  }

  /** A new scene: nothing is counted or cancelled for it. */
  reset(): void {
    this.generation = new AbortController();
    this.modelAborts.clear();
    this.pending.clear();
    this.cancelled.clear();
  }

  /** Leaving: every loading operation is aborted; what is queued still runs, to find no scene. */
  abort(): void {
    this.generation.abort();
    this.modelAborts.clear();
  }
}
