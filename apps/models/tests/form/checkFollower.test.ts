import { describe, expect, it, vi } from 'vitest';
import { ApiError, type FollowOptions, type StreamEnd } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';
import { createCheckFollower } from '../../src/form/checkFollower';

const op = (id: string, state: Operation['state']): Operation =>
  ({ id, kind: 'file-check', state, created: '2026-11-29T10:00:00Z', result: { uploadId: `u-${id}` } }) as Operation;
const noSleep = async () => undefined;

/** A follow that stays open until the test settles it. */
function controllableFollow() {
  const open = new Map<string, (end: StreamEnd) => void>();
  const follow = vi.fn(
    (id: string, options: FollowOptions) =>
      new Promise<StreamEnd>((resolve) => {
        open.set(id, resolve);
        options.signal?.addEventListener('abort', () => resolve({ reason: 'aborted', operation: undefined }));
      }),
  );
  return { follow, open };
}

describe('following file checks under the per-user stream limit (W7, MAJOR 1)', () => {
  it('follows at most 3 checks over SSE at once; the others start when a slot frees', async () => {
    const { follow, open } = controllableFollow();
    const follower = createCheckFollower({ follow, get: vi.fn(), sleep: noSleep });
    const signal = new AbortController().signal;
    const ids = Array.from({ length: 8 }, (_, i) => `op${i}`);
    const results = ids.map((id) => follower.watch(id, signal));
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(3));
    open.get('op0')!({ reason: 'finished', operation: op('op0', 'succeeded') });
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(4));
    for (const id of ids) {
      await vi.waitFor(() => expect(open.has(id)).toBe(true));
      open.get(id)!({ reason: 'finished', operation: op(id, 'succeeded') });
    }
    const done = await Promise.all(results);
    expect(done.map((o) => o?.state)).toEqual(Array(8).fill('succeeded'));
    expect(follow).toHaveBeenCalledTimes(8);
  });

  it('every state on the way is passed on, from the stream and from polling (#723)', async () => {
    const delayed = { ...op('op1', 'running'), progress: { percent: 5, step: 'VIRUS_SCAN_DELAYED' } };
    const follow = vi.fn(async (_id: string, options: FollowOptions): Promise<StreamEnd> => {
      options.onOperation(delayed);
      return { reason: 'superseded', operation: undefined };
    });
    const states = [delayed, op('op1', 'succeeded')];
    const get = vi.fn(async () => states.shift()!);
    const onState = vi.fn();
    await createCheckFollower({ follow, get, sleep: noSleep }).watch('op1', new AbortController().signal, onState);
    expect(onState.mock.calls).toEqual([[delayed], [delayed]]);
  });

  it('a superseded stream falls back to polling the operation until it is terminal, never "interrupted"', async () => {
    const follow = vi.fn(async (): Promise<StreamEnd> => ({ reason: 'superseded', operation: undefined }));
    const states: Operation['state'][] = ['running', 'running', 'succeeded'];
    const get = vi.fn(async (id: string) => op(id, states.shift() ?? 'succeeded'));
    const follower = createCheckFollower({ follow, get, sleep: noSleep });
    await expect(follower.watch('op1', new AbortController().signal)).resolves.toMatchObject({ state: 'succeeded' });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('polling backs off from 2 s by ×1.5 up to 10 s (no request storm while a check runs long)', async () => {
    const follow = vi.fn(async (): Promise<StreamEnd> => ({ reason: 'superseded', operation: undefined }));
    let polls = 0;
    const get = vi.fn(async (id: string) => op(id, ++polls < 8 ? 'running' : 'succeeded'));
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => undefined);
    await createCheckFollower({ follow, get, sleep }).watch('op1', new AbortController().signal);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([2_000, 3_000, 4_500, 6_750, 10_000, 10_000, 10_000]);
  });

  it('a broken stream (network) polls too; a transient polling error is retried', async () => {
    const follow = vi.fn(async (): Promise<StreamEnd> => Promise.reject(new TypeError('Failed to fetch')));
    let calls = 0;
    const get = vi.fn(async (id: string) => {
      if (calls++ === 0) throw new TypeError('Failed to fetch');
      return op(id, 'failed');
    });
    const follower = createCheckFollower({ follow, get, sleep: noSleep });
    await expect(follower.watch('op1', new AbortController().signal)).resolves.toMatchObject({ state: 'failed' });
  });

  it('a final refusal (404: not this user’s operation) rejects instead of polling forever', async () => {
    const refusal = new ApiError({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' });
    const follower = createCheckFollower({
      follow: vi.fn(async () => Promise.reject(refusal)),
      get: vi.fn(),
      sleep: noSleep,
    });
    await expect(follower.watch('op1', new AbortController().signal)).rejects.toBe(refusal);
  });

  it('a check aborted while it waits for a slot never opens a stream and frees nothing it did not take', async () => {
    const { follow, open } = controllableFollow();
    const follower = createCheckFollower({ follow, get: vi.fn(), sleep: noSleep, maxStreams: 1 });
    const first = follower.watch('a', new AbortController().signal);
    const controller = new AbortController();
    const queued = follower.watch('b', controller.signal);
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(queued).resolves.toBeUndefined();
    open.get('a')!({ reason: 'finished', operation: op('a', 'succeeded') });
    await first;
    const third = follower.watch('c', new AbortController().signal);
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(2));
    open.get('c')!({ reason: 'finished', operation: op('c', 'succeeded') });
    await expect(third).resolves.toMatchObject({ state: 'succeeded' });
    expect(follow.mock.calls.map(([id]) => id)).toEqual(['a', 'c']);
  });
});
