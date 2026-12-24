// Following the server's checks of uploaded files (operation `file-check`, ADR 0005 R30) without running out of
// streams: the server keeps at most SSE_MAX_STREAMS_PER_USER (5) operation streams per user and closes the oldest
// with `superseded` (service-kit operation-events, W7). A model with ten textures uploads a dozen files at once, and
// the user may have another tab open. So at most MAX_STREAMS checks of this page are followed over SSE at a time,
// the rest wait for a free slot, and a stream that is superseded or breaks falls back to polling the operation
// (`GET /api/operations/{id}`, its documented fallback). A successful upload is therefore never declared interrupted.
import { followOperation, isApiError, type FollowOptions, type StreamEnd } from '@mish/api-client';
import { getOperation, type Operation } from '@mish/api-client/operations';

/** Below the server's 5, leaving room for another tab or the detail's processing stream. */
export const MAX_STREAMS = 3;
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export interface CheckFollowerDeps {
  follow: (operationId: string, options: FollowOptions) => Promise<StreamEnd>;
  get: (operationId: string, options: { signal: AbortSignal }) => Promise<Operation>;
  maxStreams: number;
  /** First polling interval (it grows to 10 s). */
  pollMs: number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** A refusal that will not change by asking again (the operation is not this user's, or gone). */
const isFinalRefusal = (error: unknown) =>
  isApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 401;

export interface CheckFollower {
  /**
   * The terminal state of the operation, or `undefined` when `signal` aborted (the file was removed or the page left).
   * Rejects only on a final refusal (4xx) of the operation itself. `onState` sees every state on the way.
   */
  watch(operationId: string, signal: AbortSignal, onState?: (state: Operation) => void): Promise<Operation | undefined>;
}

export function createCheckFollower(overrides: Partial<CheckFollowerDeps> = {}): CheckFollower {
  const deps: CheckFollowerDeps = {
    follow: followOperation,
    get: (id, options) => getOperation(id, options),
    maxStreams: MAX_STREAMS,
    pollMs: 2_000,
    sleep: defaultSleep,
    ...overrides,
  };
  let active = 0;
  const waiting: (() => void)[] = [];

  /** A stream slot; false when `signal` aborted while waiting for one. */
  const acquire = (signal: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      if (signal.aborted) return resolve(false);
      if (active < deps.maxStreams) {
        active++;
        return resolve(true);
      }
      const start = () => {
        signal.removeEventListener('abort', cancel);
        active++;
        resolve(true);
      };
      const cancel = () => {
        const index = waiting.indexOf(start);
        if (index >= 0) waiting.splice(index, 1);
        resolve(false);
      };
      waiting.push(start);
      signal.addEventListener('abort', cancel, { once: true });
    });

  const release = () => {
    active--;
    waiting.shift()?.();
  };

  async function poll(
    operationId: string,
    signal: AbortSignal,
    onState: (state: Operation) => void,
  ): Promise<Operation | undefined> {
    let delay = deps.pollMs;
    while (!signal.aborted) {
      try {
        const operation = await deps.get(operationId, { signal });
        if (TERMINAL.has(operation.state)) return operation;
        onState(operation);
      } catch (error) {
        if (signal.aborted) return undefined;
        if (isFinalRefusal(error)) throw error;
        console.warn('[models] polling the file check failed; trying again', (error as Error | undefined)?.name);
      }
      await deps.sleep(delay, signal);
      delay = Math.min(Math.round(delay * 1.5), 10_000);
    }
    return undefined;
  }

  return {
    async watch(operationId, signal, onState = () => undefined) {
      if (!(await acquire(signal))) return undefined;
      let end: StreamEnd | undefined;
      try {
        end = await deps.follow(operationId, { onOperation: onState, signal });
      } catch (error) {
        if (signal.aborted) return undefined;
        if (isFinalRefusal(error)) throw error;
        console.warn('[models] the file check stream broke; polling instead', (error as Error | undefined)?.name);
      } finally {
        release();
      }
      if (signal.aborted) return undefined;
      if (end?.reason === 'finished') return end.operation;
      // superseded (another stream of this user took the slot) or broken: ask for the state instead.
      return poll(operationId, signal, onState);
    },
  };
}

/** The one follower of the page: every upload form of this tab shares its stream slots. */
export const checkFollower = createCheckFollower();
