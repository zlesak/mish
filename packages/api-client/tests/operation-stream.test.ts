import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authFetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
const refreshAccessToken = vi.fn(async () => 'fresh');
vi.mock('@mish/auth', () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => authFetch(input, init),
  refreshAccessToken: () => refreshAccessToken(),
}));
const { followOperation, readEvents } = await import('../src/operation-stream');

const op = (state: string, percent = 0) =>
  JSON.stringify({
    id: 'op-1',
    kind: 'model-processing',
    state,
    progress: { percent },
    created: '2026-11-28T10:00:00Z',
  });

/** A text/event-stream response delivered in the given chunks. */
function sse(...chunks: string[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const lastEventIds = () => authFetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('last-event-id'));
const sleep = vi.fn(async (_ms: number) => undefined);
const states: string[] = [];
const follow = (signal?: AbortSignal) =>
  followOperation('op-1', { onOperation: (o) => states.push(o.state), sleep, ...(signal ? { signal } : {}) });

beforeEach(() => {
  authFetch.mockReset();
  refreshAccessToken.mockClear();
  sleep.mockClear();
  states.length = 0;
});
afterEach(() => vi.restoreAllMocks());

describe('readEvents (text/event-stream)', () => {
  it('ids, event names, multi-line data, CRLF, comments and events split across chunks', async () => {
    const res = sse(
      'id: 1\r\nevent: operation\r\ndata: {"a":\r\ndata: 1}\r\n\r\n: heartbeat\n\nid: 2\nev',
      'ent: closed\ndata: x\n\n',
    );
    const events = [];
    for await (const e of readEvents(res.body!)) events.push(e);
    expect(events).toEqual([
      { id: '1', event: 'operation', data: '{"a":\n1}' },
      { id: '2', event: 'closed', data: 'x' },
    ]);
  });
});

describe('followOperation (R16 fetch stream, W7 closed rules)', () => {
  it('streams with Accept text/event-stream through authFetch until a terminal state', async () => {
    authFetch.mockResolvedValueOnce(
      sse(
        `id: 1\nevent: operation\ndata: ${op('running', 40)}\n\n`,
        `id: 2\nevent: operation\ndata: ${op('succeeded', 100)}\n\n`,
      ),
    );
    const end = await follow();
    expect(end).toMatchObject({ reason: 'finished', operation: { state: 'succeeded' } });
    expect(states).toEqual(['running', 'succeeded']);
    expect(authFetch.mock.calls[0]![0]).toBe('/api/operations/op-1/events');
    expect(new Headers(authFetch.mock.calls[0]![1]?.headers).get('accept')).toBe('text/event-stream');
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('closed superseded: never reconnects (another tab holds the slot)', async () => {
    authFetch.mockResolvedValueOnce(
      sse(`id: 3\nevent: operation\ndata: ${op('running')}\n\n`, 'event: closed\ndata: {"reason":"superseded"}\n\n'),
    );
    authFetch.mockResolvedValue(sse(`id: 9\nevent: operation\ndata: ${op('succeeded')}\n\n`));
    expect(await follow()).toMatchObject({ reason: 'superseded', operation: { state: 'running' } });
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('closed expired: reconnects at once (no backoff) with Last-Event-ID; authFetch supplies the fresh token', async () => {
    authFetch.mockResolvedValueOnce(
      sse(`id: 4\nevent: operation\ndata: ${op('running')}\n\n`, 'event: closed\ndata: {"reason":"expired"}\n\n'),
    );
    authFetch.mockResolvedValueOnce(sse(`id: 5\nevent: operation\ndata: ${op('succeeded')}\n\n`));
    expect(await follow()).toMatchObject({ reason: 'finished' });
    expect(lastEventIds()).toEqual([null, '4']);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('an end without closed before a terminal state (server restart, network): backoff, then Last-Event-ID', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    authFetch.mockResolvedValueOnce(sse(`id: 6\nevent: operation\ndata: ${op('running')}\n\n`));
    authFetch.mockRejectedValueOnce(new TypeError('network'));
    authFetch.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    authFetch.mockResolvedValueOnce(sse(`id: 7\nevent: operation\ndata: ${op('failed')}\n\n`));
    expect(await follow()).toMatchObject({ reason: 'finished', operation: { state: 'failed' } });
    expect(lastEventIds()).toEqual([null, '6', '6', '6']);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 4_000]);
  });

  it('a 404 (operation gone or not visible, D7) rejects with the problem instead of retrying', async () => {
    authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ type: '/problems/not-found', title: 'Not found', status: 404, code: 'NOT_FOUND' }),
        {
          status: 404,
          headers: { 'Content-Type': 'application/problem+json' },
        },
      ),
    );
    await expect(follow()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('abort stops following', async () => {
    const controller = new AbortController();
    authFetch.mockImplementation(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    expect(await follow(controller.signal)).toEqual({ reason: 'aborted', operation: undefined });
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('DEVCR-V4 MINOR-4: a server that always answers closed{expired} gets one immediate reconnect, then refresh + backoff', async () => {
    const controller = new AbortController();
    authFetch.mockImplementation(async () => sse('event: closed\ndata: {"reason":"expired"}\n\n'));
    sleep.mockImplementation(async () => {
      if (sleep.mock.calls.length >= 4) controller.abort();
    });
    expect(await follow(controller.signal)).toMatchObject({ reason: 'aborted' });
    // connect, immediate reconnect, then each further expired waits: 1 + 1 + 4 connects for 4 sleeps.
    expect(authFetch.mock.calls.length).toBeLessThanOrEqual(6);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(refreshAccessToken).toHaveBeenCalledTimes(4);
  });

  it('an expired close after progress events reconnects at once again (the guard resets on an event)', async () => {
    authFetch.mockResolvedValueOnce(
      sse(`id: 1\nevent: operation\ndata: ${op('running')}\n\n`, 'event: closed\ndata: {"reason":"expired"}\n\n'),
    );
    authFetch.mockResolvedValueOnce(
      sse(`id: 2\nevent: operation\ndata: ${op('running')}\n\n`, 'event: closed\ndata: {"reason":"expired"}\n\n'),
    );
    authFetch.mockResolvedValueOnce(sse(`id: 3\nevent: operation\ndata: ${op('succeeded')}\n\n`));
    expect(await follow()).toMatchObject({ reason: 'finished' });
    expect(sleep).not.toHaveBeenCalled();
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it('another user signed in meanwhile (SessionUserChangedError): stops, never follows as that user', async () => {
    authFetch.mockRejectedValueOnce(Object.assign(new Error('user changed'), { name: 'SessionUserChangedError' }));
    await expect(follow()).rejects.toMatchObject({ name: 'SessionUserChangedError' });
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('DEVCR-V4 MINOR-4R: the initial snapshot on every connect (same id) is no progress; expired loops stay bounded', async () => {
    const controller = new AbortController();
    authFetch.mockImplementation(async () =>
      sse(`id: 5\nevent: operation\ndata: ${op('running', 40)}\n\n`, 'event: closed\ndata: {"reason":"expired"}\n\n'),
    );
    sleep.mockImplementation(async () => {
      if (sleep.mock.calls.length >= 4) controller.abort();
    });
    expect(await follow(controller.signal)).toMatchObject({ reason: 'aborted' });
    expect(authFetch.mock.calls.length).toBeLessThanOrEqual(6);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(refreshAccessToken).toHaveBeenCalledTimes(4);
  });
});
