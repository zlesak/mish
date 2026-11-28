// Progress of an asynchronous operation over SSE (docs/api/operations.yaml `streamOperationEvents`), read with
// `fetch` + stream so the request carries `Authorization` (ADR 0004 R16; EventSource cannot send it).
// Reconnect rules (W7): the server's last event `closed` says why it ends the stream early —
//   superseded → never reconnect (another tab took the slot; reconnecting would push that one out in turn),
//   expired    → reconnect at once with the current (refreshed) token and Last-Event-ID; a second `expired` with no
//                event in between (server clock ahead of Keycloak, DEVCR-V4 MINOR-4) forces a token refresh and backs
//                off, so a tab never loops;
// any other end before a terminal state (network, restart) → reconnect with backoff and Last-Event-ID.
import { authFetch, refreshAccessToken } from '@mish/auth';
import type { Operation } from './generated/operations';
import { toApiError } from './problem';

export type StreamEnd =
  /** The operation reached succeeded / failed / cancelled. */
  | { reason: 'finished'; operation: Operation }
  /** The server dropped this stream for a newer one of the same user: poll the detail (Retry-After) if needed. */
  | { reason: 'superseded'; operation: Operation | undefined }
  | { reason: 'aborted'; operation: Operation | undefined };

export interface FollowOptions {
  onOperation: (operation: Operation) => void;
  signal?: AbortSignal;
  /** Backoff after an unexplained end: first delay and cap (default 1 s doubling to 30 s). */
  backoff?: { initialMs: number; maxMs: number };
  /** Waits between attempts (tests replace it). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

interface SseEvent {
  id: string | undefined;
  event: string;
  data: string;
}

/** Parses `text/event-stream` (WHATWG): `id`, `event`, multi-line `data`, `:` comments (heartbeats). */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let id: string | undefined;
  let event = '';
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.search(/\r\n|\r|\n/)) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + (buffer.startsWith('\r\n', newline) ? 2 : 1));
        if (line === '') {
          if (data.length > 0) yield { id, event: event || 'message', data: data.join('\n') };
          event = '';
          data = [];
          continue;
        }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const raw = colon < 0 ? '' : line.slice(colon + 1);
        const fieldValue = raw.startsWith(' ') ? raw.slice(1) : raw;
        if (field === 'id') id = fieldValue;
        else if (field === 'event') event = fieldValue;
        else if (field === 'data') data.push(fieldValue);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** Follows an operation until it finishes, is superseded or the signal aborts. 4xx answers reject with ApiError. */
export async function followOperation(operationId: string, options: FollowOptions): Promise<StreamEnd> {
  const { signal, onOperation } = options;
  const { initialMs, maxMs } = options.backoff ?? { initialMs: 1_000, maxMs: 30_000 };
  const sleep = options.sleep ?? defaultSleep;
  const url = `/api/operations/${encodeURIComponent(operationId)}/events`;
  let lastEventId: string | undefined;
  let last: Operation | undefined;
  let delay = initialMs;
  /** The previous connection ended with `closed{expired}` and this one has had no event yet. */
  let expiredBefore = false;

  const aborted = (): StreamEnd => ({ reason: 'aborted', operation: last });

  while (!signal?.aborted) {
    let immediate = false;
    let expiredAgain = false;
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      if (lastEventId !== undefined) headers.set('Last-Event-ID', lastEventId);
      // The server sends the current state first on every connect (same id as before when nothing changed): only an
      // event past this id is progress and may reset the expired guard (DEVCR-V4 MINOR-4R).
      const resumedFrom = lastEventId === undefined ? undefined : Number(lastEventId);
      const response = await authFetch(url, { headers, ...(signal ? { signal } : {}) });
      if (response.status >= 400 && response.status < 500) throw await toApiError(response);
      if (response.ok && response.body) {
        for await (const event of readEvents(response.body)) {
          if (event.id !== undefined) lastEventId = event.id;
          if (event.event === 'operation') {
            last = JSON.parse(event.data) as Operation;
            if (resumedFrom === undefined || !(Number(event.id) <= resumedFrom)) {
              delay = initialMs;
              expiredBefore = false;
            }
            onOperation(last);
            if (TERMINAL.has(last.state)) return { reason: 'finished', operation: last };
          } else if (event.event === 'closed') {
            const reason = (JSON.parse(event.data) as { reason?: unknown }).reason;
            if (reason === 'superseded') return { reason: 'superseded', operation: last };
            // expired: the token ran out; authFetch sends the current one (refreshed before exp). Once at once; again
            // without any event in between: refresh the token and back off.
            if (reason === 'expired') {
              if (expiredBefore) expiredAgain = true;
              else immediate = true;
              expiredBefore = true;
            }
          }
        }
      }
    } catch (error) {
      if (signal?.aborted) return aborted();
      // A refusal (4xx) or a user change on this page (@mish/auth SessionUserChangedError) ends the following.
      if (error instanceof Error && (error.name === 'ApiError' || error.name === 'SessionUserChangedError'))
        throw error;
      console.warn(
        `[@mish/api-client] operation stream ${operationId} broke; reconnecting`,
        (error as Error | undefined)?.name,
      );
    }
    if (signal?.aborted) break;
    if (expiredAgain) {
      await refreshAccessToken().catch((error: unknown) =>
        console.warn('[@mish/api-client] token refresh before reconnect failed', (error as Error | undefined)?.name),
      );
    }
    if (!immediate) {
      await sleep(delay, signal);
      delay = Math.min(delay * 2, maxMs);
    }
  }
  return aborted();
}
