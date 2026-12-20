// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLearningCollector, MAX_FAILURES, type CollectorOptions, type LearningEvent } from '../src/collector';

interface Sent {
  url: string;
  init: RequestInit;
  body: { release: string; events: LearningEvent[] };
}

const stops: (() => void)[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  setVisibility('visible');
});

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function setup(options: Partial<CollectorOptions> & { status?: () => number } = {}) {
  const sent: Sent[] = [];
  const idle: (() => void)[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) });
    const status = options.status?.() ?? 202;
    return new Response(null, { status });
  });
  const collector = createLearningCollector({
    release: '1.4.0',
    getToken: async () => 'test-token-1',
    fetch: fetchFn as unknown as typeof fetch,
    idle: (work) => void idle.push(work),
    ...options,
  });
  stops.push(collector.stop);
  return {
    collector,
    sent,
    fetchFn,
    /** Runs the work handed to requestIdleCallback so far. */
    runIdle: async () => {
      for (const work of idle.splice(0)) work();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

const dwell = (n = 1): LearningEvent => ({
  kind: 'subchapter-dwell',
  chapterId: 'ch-1',
  subchapterId: `s-${n}`,
  durationMs: 1000 * n,
});

describe('learning collector (AN-046, R78, R79)', () => {
  it('AN-046: nothing before 30 s; then one batch via fetch keepalive with the token in a header, never in the URL', async () => {
    const t = setup();
    t.collector.push(dwell(1));
    t.collector.push(dwell(2));
    await vi.advanceTimersByTimeAsync(29_999);
    await t.runIdle();
    expect(t.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await t.runIdle();
    expect(t.sent).toHaveLength(1);
    const [s] = t.sent;
    expect(s!.url).toBe('/api/learning-events');
    expect(s!.init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
    expect(s!.init.headers).toEqual({ Authorization: 'Bearer test-token-1', 'Content-Type': 'application/json' });
    expect(s!.url).not.toContain('test-token-1');
    expect(s!.body).toEqual({ release: '1.4.0', events: [dwell(1), dwell(2)] });
  });

  it('AN-046: the send runs in requestIdleCallback, not in the timer itself (no work on the main thread at a tick)', async () => {
    const t = setup();
    t.collector.push(dwell());
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.fetchFn).not.toHaveBeenCalled();
    await t.runIdle();
    expect(t.fetchFn).toHaveBeenCalledTimes(1);
  });

  it('AN-046: at most one batch per 30 s and at most 20 events in it; what does not fit is dropped (memory only)', async () => {
    const t = setup();
    for (let i = 1; i <= 25; i++) t.collector.push(dwell(i));
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    for (let i = 26; i <= 30; i++) t.collector.push(dwell(i));
    await vi.advanceTimersByTimeAsync(10_000);
    await t.runIdle();
    expect(t.sent.map((s) => s.body.events.length)).toEqual([20]);
    await vi.advanceTimersByTimeAsync(20_000);
    await t.runIdle();
    expect(t.sent.map((s) => s.body.events.length)).toEqual([20, 5]);
    expect(t.sent[0]!.body.events.at(-1)).toEqual(dwell(20));
    expect(t.sent[1]!.body.events[0]).toEqual(dwell(26));
  });

  it('AN-046: when the page is hidden, the hooks add what they hold and the batch goes at once with keepalive', async () => {
    const t = setup();
    t.collector.push(dwell(1));
    const off = t.collector.beforeFlush(() => t.collector.push(dwell(2)));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.body.events).toEqual([dwell(1), dwell(2)]);
    expect(t.sent[0]!.init.keepalive).toBe(true);
    off();
    setVisibility('visible');
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    // Nothing held, nothing queued: no empty batch.
    expect(t.sent).toHaveLength(1);
  });

  it('AN-046 (R79): a failed batch is retried at the next ticks and dropped after 3 failures (429, 5xx, network, no token)', async () => {
    let attempt = 0;
    const statuses = [429, 503];
    const t = setup({ status: () => statuses[attempt++] ?? 202 });
    // A third failure: the network itself.
    const real = t.fetchFn.getMockImplementation()!;
    let calls = 0;
    t.fetchFn.mockImplementation(async (url, init) => {
      calls++;
      if (calls === 3) {
        t.sent.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) });
        throw new TypeError('Failed to fetch');
      }
      return real(url, init);
    });
    t.collector.push(dwell(1));
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      await t.runIdle();
    }
    expect(t.sent.map((s) => s.body.events)).toEqual([[dwell(1)], [dwell(1)], [dwell(1)]]);
    t.collector.push(dwell(2));
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    // dwell(1) is gone after its third failure; only the new event goes.
    expect(t.sent.at(-1)!.body.events).toEqual([dwell(2)]);
  });

  it('AN-046: without a token nothing is sent and the attempt counts as a failure', async () => {
    const t = setup({ getToken: async () => null });
    t.collector.push(dwell(1));
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      await t.runIdle();
    }
    expect(t.fetchFn).not.toHaveBeenCalled();
  });

  it('R74: with analytics.client switched off nothing is sent and what was queued is dropped', async () => {
    let on = true;
    const t = setup({ enabled: () => on });
    t.collector.push(dwell(1));
    on = false;
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    t.collector.push(dwell(2));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.fetchFn).not.toHaveBeenCalled();
    on = true;
    t.collector.push(dwell(3));
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    expect(t.sent.map((s) => s.body.events)).toEqual([[dwell(3)]]);
  });

  it('R79: only memory – the collector touches no storage (no IndexedDB, localStorage, sessionStorage, cookies)', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const t = setup();
    t.collector.push(dwell(1));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe('');
    expect(t.sent).toHaveLength(1);
  });

  it('R81: an area pick leaves the browser with its UV rounded to 1/256 (the server rounds again, AN-045)', async () => {
    const t = setup();
    t.collector.push({
      kind: 'area-select',
      modelId: 'm-1',
      textureId: 't-1',
      uv: [0.123456, 0.999],
      context: 'model',
    });
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent[0]!.body.events).toEqual([
      { kind: 'area-select', modelId: 'm-1', textureId: 't-1', uv: [32 / 256, 256 / 256], context: 'model' },
    ]);
  });

  it('MINOR-1: a UV outside the texture (tiled or wrapped geometry UVs) is clamped to [0, 1], not refused with the batch', async () => {
    const t = setup();
    t.collector.push({ kind: 'area-select', modelId: 'm-1', textureId: 't-1', uv: [1.2, -0.1], context: 'model' });
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent[0]!.body.events).toEqual([
      { kind: 'area-select', modelId: 'm-1', textureId: 't-1', uv: [1, 0], context: 'model' },
    ]);
  });

  it('MINOR-3: a hide while a periodic send is still in flight sends the hide-time events too (keepalive, parallel)', async () => {
    const t = setup();
    t.fetchFn.mockImplementation(async (url, init) => {
      t.sent.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) });
      return new Promise<Response>(() => undefined); // the periodic request hangs (slow network)
    });
    t.collector.push(dwell(1));
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    t.collector.beforeFlush(() => t.collector.push(dwell(2)));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent.map((s) => s.body.events)).toEqual([[dwell(1)], [dwell(2)]]);
  });

  it('MINOR-3: a hide with a batch held after a failure sends the held batch and the hide-time events together', async () => {
    let attempt = 0;
    const t = setup({ status: () => (attempt++ === 0 ? 503 : 202) });
    t.collector.push(dwell(1));
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    t.collector.beforeFlush(() => t.collector.push(dwell(2)));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent.map((s) => s.body.events)).toEqual([[dwell(1)], [dwell(1), dwell(2)]]);
    // Accepted: nothing is held or sent again.
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    expect(t.sent).toHaveLength(2);
  });

  it('MINOR-3: a held batch plus the queue never exceed 20 events; the rest waits for the next send', async () => {
    let attempt = 0;
    const t = setup({ status: () => (attempt++ === 0 ? 503 : 202) });
    for (let i = 1; i <= 15; i++) t.collector.push(dwell(i));
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    for (let i = 16; i <= 25; i++) t.collector.push(dwell(i));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent.map((s) => s.body.events.length)).toEqual([15, 20]);
    expect(t.sent[1]!.body.events.at(-1)).toEqual(dwell(20));
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(30_000);
    await t.runIdle();
    expect(t.sent[2]!.body.events).toEqual([21, 22, 23, 24, 25].map((n) => dwell(n)));
  });

  it.each(['the retry first', 'the hide batch first'])(
    'NEW-MINOR-1: two failed batches merged in a race keep the larger failure count – at most 3 tries (%s)',
    async (order) => {
      const pending: ((r: Response) => void)[] = [];
      const t = setup();
      t.fetchFn.mockImplementation(async (url, init) => {
        t.sent.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) });
        return new Promise<Response>((resolve) => pending.push(resolve));
      });
      const answer = async (i: number) => {
        pending[i]!(new Response(null, { status: 503 }));
        await vi.advanceTimersByTimeAsync(0);
      };
      const tick = async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await t.runIdle();
      };
      t.collector.push(dwell(1));
      await tick();
      await answer(0); // dwell(1) failed once
      await tick(); // #1 [dwell 1], try 2, in flight
      t.collector.push(dwell(2));
      setVisibility('hidden'); // #2 [dwell 2], try 1, in parallel
      await vi.advanceTimersByTimeAsync(0);
      setVisibility('visible');
      for (const i of order === 'the retry first' ? [1, 2] : [2, 1]) await answer(i);
      for (let i = 3; i < 6; i++) {
        await tick();
        if (pending[i]) await answer(i);
      }
      const tries = t.sent.filter((b) => b.body.events.some((e) => JSON.stringify(e) === JSON.stringify(dwell(1))));
      expect(tries.length).toBeLessThanOrEqual(MAX_FAILURES);
    },
  );

  it('timer(): counts only visible time and starts again after take()', async () => {
    const t = setup();
    const timer = t.collector.timer();
    await vi.advanceTimersByTimeAsync(5_000);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(60_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(timer.take()).toBe(7_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(timer.take()).toBe(1_000);
    timer.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(timer.take()).toBe(0);
  });

  it('after stop() nothing is queued or sent and the listeners are gone', async () => {
    const removed = vi.spyOn(document, 'removeEventListener');
    const t = setup();
    t.collector.push(dwell(1));
    t.collector.stop();
    t.collector.push(dwell(2));
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(60_000);
    await t.runIdle();
    expect(t.fetchFn).not.toHaveBeenCalled();
    expect(removed.mock.calls.map((c) => c[0])).toContain('visibilitychange');
  });
});
