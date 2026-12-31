import path from 'node:path';
import { Worker, type ResourceLimits } from 'node:worker_threads';
import type { FromWorker, ToWorker } from './worker';
import type { ConversionFailureReason, SessionOptions, SessionResult, SourceKind } from './session';

export interface RunOptions {
  readonly kind: SourceKind;
  readonly name: string;
  /** The operation's signal (shutdown, lost lease): the worker is terminated and the run rejects with the reason. */
  readonly signal: AbortSignal;
}

export interface RunnerLimits {
  /** Whole run, from the request (the wait for the slot included) to the result. */
  readonly timeoutMs: number;
  /** V8 heap of the worker (`resourceLimits.maxOldGenerationSizeMb`). */
  readonly maxHeapMb: number;
  /** Typed arrays and buffers of the conversion (counted by the session). */
  readonly maxMemoryMb: number;
  /** A GLB larger than this is not re-coded (`unchanged`). Default 32. */
  readonly glbRecodeMaxMb?: number;
}

export type RunResult = SessionResult;

/** Bytes per message to the worker (GridFS chunks are 255 KiB; fewer round trips, still small). */
const BATCH_BYTES = 1024 * 1024;

/**
 * Where the worker's code is: next to this file, compiled (`worker.js` in dist) or, under Vitest, the TypeScript source
 * that Node runs with type stripping.
 */
export const workerFile = (): string => path.join(__dirname, `worker${path.extname(__filename)}`);

/**
 * Runs conversions in `worker_threads` (ADR 0005 R29), one at a time (a FIFO semaphore: concurrency 1 for the whole
 * process, however many model-processing jobs the queue runs), each in a fresh worker that is terminated afterwards, so
 * all its memory goes back. Never throws for a failed conversion: TIMEOUT, RESOURCE_LIMIT (worker heap or the session's
 * budget), INVALID_FILE or ERROR come back as a result. Only an abort of the operation rejects.
 */
export class ConversionRunner {
  private tail: Promise<void> = Promise.resolve();
  private running = 0;
  /** Read at the start of each run (tests lower them on a running app). */
  limits: RunnerLimits;
  private readonly file: string;

  constructor(limits: RunnerLimits, file: string = workerFile()) {
    this.limits = limits;
    this.file = file;
  }

  /** Conversions running right now (0 or 1). */
  get active(): number {
    return this.running;
  }

  /**
   * The timeout counts from this call, the wait for the slot included (DEVCR-M2-12 MINOR-3): with several
   * model-processing jobs at once, a queued conversion must not push its job past the queue's job timeout. One that
   * waited the whole timeout ends TIMEOUT without starting.
   */
  async run(source: AsyncIterable<Uint8Array>, options: RunOptions): Promise<RunResult> {
    const deadline = Date.now() + this.limits.timeoutMs;
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise((resolve) => (release = resolve));
    let waitTimer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      waitTimer = setTimeout(() => resolve('timeout'), this.limits.timeoutMs);
    });
    let started = false;
    try {
      const turn = await Promise.race([previous.then(() => 'turn' as const), timedOut]);
      clearTimeout(waitTimer);
      if (turn === 'timeout')
        return {
          kind: 'failed',
          reason: 'TIMEOUT',
          detail: `waited ${this.limits.timeoutMs} ms for the conversion slot`,
        };
      options.signal.throwIfAborted();
      started = true;
      this.running++;
      return await this.runOne(source, options, Math.max(1, deadline - Date.now()));
    } finally {
      clearTimeout(waitTimer);
      if (started) this.running--;
      // Never hand the slot on before the previous conversion has released it (a skipped one returns early).
      previous.then(release, release);
    }
  }

  private runOne(source: AsyncIterable<Uint8Array>, options: RunOptions, timeoutMs: number): Promise<RunResult> {
    const { maxHeapMb, maxMemoryMb } = this.limits;
    const resourceLimits: ResourceLimits = {
      maxOldGenerationSizeMb: maxHeapMb,
      maxYoungGenerationSizeMb: Math.max(4, Math.min(64, Math.floor(maxHeapMb / 8))),
    };
    const worker = new Worker(this.file, {
      workerData: {
        kind: options.kind,
        name: options.name,
        maxMemoryBytes: maxMemoryMb * 1024 * 1024,
        glbRecodeMaxBytes: (this.limits.glbRecodeMaxMb ?? 32) * 1024 * 1024,
      } satisfies SessionOptions,
      resourceLimits,
      // No inherited inspector/flags beyond the app's; the worker gets no environment of its own (no secrets needed).
      env: {},
      // Under Vitest the worker is TypeScript run by type stripping; Node warns once per worker that it guessed ESM.
      ...(this.file.endsWith('.ts')
        ? { execArgv: [...process.execArgv, '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'] }
        : {}),
      stdout: false,
      stderr: false,
    });

    return new Promise<RunResult>((resolve, reject) => {
      let settled = false;
      let ackWaiter: (() => void) | null = null;
      const finish = (outcome: { result: RunResult } | { error: unknown }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal.removeEventListener('abort', onAbort);
        ackWaiter?.();
        // eslint-disable-next-line @typescript-eslint/no-floating-promises -- terminate() of a worker does not reject
        void worker.terminate();
        if ('result' in outcome) resolve(outcome.result);
        else reject(outcome.error);
      };
      const fail = (reason: ConversionFailureReason, detail: string) =>
        finish({ result: { kind: 'failed', reason, detail } });
      const timer = setTimeout(() => fail('TIMEOUT', `conversion over ${timeoutMs} ms`), timeoutMs);
      const onAbort = () => finish({ error: options.signal.reason });
      options.signal.addEventListener('abort', onAbort, { once: true });

      worker.on('message', (message: FromWorker) => {
        if (message.type === 'ack') {
          const waiter = ackWaiter;
          ackWaiter = null;
          waiter?.();
        } else finish({ result: message.result });
      });
      worker.on('error', (e: Error & { code?: string }) =>
        e.code === 'ERR_WORKER_OUT_OF_MEMORY'
          ? fail('RESOURCE_LIMIT', `worker heap over ${maxHeapMb} MB`)
          : fail('ERROR', e.message),
      );
      worker.on('exit', (code) => fail('ERROR', `worker exited with code ${code}`));

      const post = (message: ToWorker, transfer: ArrayBuffer[] = []) =>
        new Promise<void>((resolveAck) => {
          ackWaiter = resolveAck;
          worker.postMessage(message, transfer);
        });

      (async () => {
        let batch: Uint8Array[] = [];
        let batchBytes = 0;
        const flush = async () => {
          if (batchBytes === 0) return;
          // A copy: the source's buffers may be slices of a shared pool and must not be transferred away.
          const data = new Uint8Array(batchBytes);
          let offset = 0;
          for (const b of batch) {
            data.set(b, offset);
            offset += b.byteLength;
          }
          batch = [];
          batchBytes = 0;
          await post({ type: 'chunk', data }, [data.buffer]);
        };
        for await (const chunk of source) {
          if (settled) return;
          batch.push(chunk);
          batchBytes += chunk.byteLength;
          if (batchBytes >= BATCH_BYTES) await flush();
        }
        if (settled) return;
        await flush();
        if (!settled) worker.postMessage({ type: 'end' } satisfies ToWorker);
      })().catch((e: unknown) => {
        // Reading the source failed (GridFS): not the file's fault, the operation retries.
        finish({ error: e });
      });
    });
  }
}
