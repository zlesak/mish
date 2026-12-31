/**
 * The browser learning-event collector (T2, ADR 0008 R78/R79, AN-046; docs/api/analytics.yaml `ingestLearningEvents`).
 * Its own lazy chunk: index.ts imports it only when `analytics.client` is on.
 * - Memory only (R79): no IndexedDB, no storage; a shared computer keeps nothing after the tab closes.
 * - At most one batch every 30 s (a timer whose send runs in requestIdleCallback), at most 20 events per batch (≤ 8 kB
 *   by construction: the longest event is ~250 B); what does not fit is dropped: T2 is orientational.
 * - When the page is hidden, the hooks first hand over what they hold (`beforeFlush`), then the batch goes at once,
 *   even while a periodic send is still in flight.
 * - `fetch` with `keepalive` and the token in `Authorization` (sendBeacon cannot send headers); never in the URL.
 * - A failed batch (no token, 4xx/5xx, network) is held and goes first in the next send, together with new events (at
 *   most 20 in all); it is dropped after its third failure.
 */
export type LearningEvent =
  | { kind: 'subchapter-dwell'; chapterId: string; subchapterId: string; durationMs: number }
  | { kind: 'model-view'; modelId: string; durationMs: number; rot: number; zoom: number; tex: number }
  | {
      kind: 'area-select';
      modelId: string;
      textureId: string;
      uv: readonly [number, number];
      context: 'model' | 'quiz';
      quizId?: string;
    };

export interface CollectorOptions {
  /** Release of the frontend (release.json, R21); the server refuses a batch without a valid one. */
  readonly release: string;
  readonly getToken: () => Promise<string | null>;
  /** The flag `analytics.client`, read before every send (the kill switch). Default: on. */
  readonly enabled?: () => boolean;
  readonly endpoint?: string;
  readonly fetch?: typeof fetch;
  /** Default requestIdleCallback (with a 5 s timeout), or setTimeout where the browser has none (Safari). */
  readonly idle?: (work: () => void) => void;
  readonly intervalMs?: number;
}

/** Visible time of one thing on screen, paused while the page is hidden (AN-046: only the active tab counts). */
export interface VisibleTimer {
  /** Milliseconds counted since the start or the last take, then starts again from 0. */
  take(): number;
  stop(): void;
}

export interface LearningCollector {
  push(event: LearningEvent): void;
  /** Called before a send on hide, so a hook can push what it holds; returns the unsubscribe. */
  beforeFlush(hook: () => void): () => void;
  timer(): VisibleTimer;
  stop(): void;
}

export const MAX_BATCH = 20;
export const SEND_EVERY_MS = 30_000;
export const MAX_FAILURES = 3;
const unit = (n: number): number => Math.round(Math.min(1, Math.max(0, n)) * 256) / 256;

export function createLearningCollector(options: CollectorOptions): LearningCollector {
  const enabled = options.enabled ?? (() => true);
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const idle =
    options.idle ??
    ((work: () => void) =>
      typeof requestIdleCallback === 'function' ? requestIdleCallback(work, { timeout: 5_000 }) : setTimeout(work, 0));
  const hooks = new Set<() => void>();
  const timers = new Set<() => void>();
  let queue: LearningEvent[] = [];
  let failed: LearningEvent[] | null = null;
  let failures = 0;
  let inFlight = 0;
  let stopped = false;

  /**
   * One batch: what is held after a failure first, then the queue, at most 20 together. A periodic send waits for one
   * in flight; the send on hide never does (keepalive requests may run side by side): the tab may be closing, and what
   * the hooks just handed over must go now (DEVCR-AN-7 MINOR-3).
   */
  const send = async (onHide = false): Promise<void> => {
    if (stopped || (inFlight > 0 && !onHide)) return;
    if (!enabled()) {
      queue = [];
      failed = null;
      return;
    }
    const held = failed ?? [];
    const events = [...held, ...queue.splice(0, MAX_BATCH - held.length)];
    if (events.length === 0) return;
    failed = null;
    // The held events have failed `failures` times; a batch without them starts counting again.
    const tries = (held.length > 0 ? failures : 0) + 1;
    inFlight++;
    const token = await options.getToken().then(
      (t) => t,
      // eslint-disable-next-line mish/no-dropped-rejection -- without a token the send counts as failed below
      () => null,
    );
    // A network error is a failed send like a refused one (counted below); nothing to log in the user's console.
    const ok =
      token !== null &&
      (await doFetch(options.endpoint ?? '/api/learning-events', {
        method: 'POST',
        keepalive: true,
        credentials: 'omit',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ release: options.release, events }),
      }).then(
        (res) => res.ok,
        () => false,
      ));
    inFlight--;
    if (ok || tries >= MAX_FAILURES || stopped) return;
    // Held for the next send (memory only); two failed batches at once keep at most 20 together and the larger failure
    // count, so no event is tried more than 3 times whichever answer came first (DEVCR-AN-7 NEW-MINOR-1).
    failures = failed === null ? tries : Math.max(failures, tries);
    failed = [...(failed ?? []), ...events].slice(0, MAX_BATCH);
  };

  const interval = setInterval(() => idle(() => void send()), options.intervalMs ?? SEND_EVERY_MS);
  const onVisibility = (): void => {
    const hidden = document.visibilityState === 'hidden';
    for (const tick of timers) tick();
    if (!hidden) return;
    for (const hook of hooks) hook();
    void send(true);
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    push(event) {
      if (stopped || queue.length >= MAX_BATCH) return;
      // R81: the pick's UV leaves the browser rounded to 1/256 (enough for an area, not a pointer trace) and inside the
      // texture: tiled or wrapped geometry UVs can leave 0–1, and the server refuses the whole batch then (MINOR-1).
      queue.push(event.kind === 'area-select' ? { ...event, uv: [unit(event.uv[0]), unit(event.uv[1])] } : event);
    },
    beforeFlush(hook) {
      hooks.add(hook);
      return () => hooks.delete(hook);
    },
    timer() {
      let total = 0;
      let since: number | null = document.visibilityState === 'hidden' ? null : Date.now();
      // On every visibility change: bank the visible stretch, and start a new one only while visible.
      const tick = (): void => {
        if (since !== null) total += Date.now() - since;
        since = document.visibilityState === 'hidden' ? null : Date.now();
      };
      timers.add(tick);
      return {
        take() {
          tick();
          const ms = total;
          total = 0;
          return ms;
        },
        stop() {
          tick();
          timers.delete(tick);
          since = null;
          total = 0;
        },
      };
    },
    stop() {
      stopped = true;
      queue = [];
      failed = null;
      hooks.clear();
      timers.clear();
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
