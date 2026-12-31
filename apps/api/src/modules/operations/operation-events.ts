import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { Request, Response } from 'express';
import { KIT_CONFIG, KIT_LOGGER, type AppConfig, type Logger, type Principal } from '@mish/service-kit';
import { isTerminal, toView, type OperationDocument } from './operation';
import { OperationsService } from './operations.service';

/**
 * Why the server ended a stream that had not reached a terminal state; sent as a last event `closed` (decision m6).
 * `superseded`: the user opened more than SSE_MAX_STREAMS_PER_USER streams and this was the oldest one, so the client
 * must not reconnect on its own (it would push out another stream, and so on). `expired`: the token expired; the
 * client reconnects with a fresh token.
 */
export type CloseReason = 'superseded' | 'expired';

interface Stream {
  readonly userId: string;
  close(reason?: CloseReason): void;
}

/** setTimeout fires at once for delays over 2^31−1 ms (~24.8 days); longer waits are re-armed in steps. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * SSE of one operation (OPS-005, R16): `text/event-stream` read by the browser with fetch + `Authorization` (never a
 * token in the URL). Right after connecting the current state comes as event `operation`, then every change; each event
 * has `id` = the operation's change counter, so a reconnect with `Last-Event-ID` gets only newer states; after a
 * terminal state the server ends the stream. The stream also ends when the token expires (R16 point 4: sign-out and a
 * removed role apply to open streams too; the client reconnects with a fresh token), keeps proxies alive with a comment
 * line (T-B2-04), and a user has at most SSE_MAX_STREAMS_PER_USER open streams: a new one closes the oldest (T-B1-05).
 */
@Injectable()
export class OperationEvents implements OnApplicationShutdown {
  private readonly streams = new Map<string, Stream[]>();

  constructor(
    private readonly operations: OperationsService,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  open(request: Request, response: Response, op: OperationDocument, principal: Principal): void {
    const lastEventId = parseLastEventId(request.headers['last-event-id']);
    let lastSent = lastEventId;
    let closed = false;
    const timers: NodeJS.Timeout[] = [];
    let unsubscribe: () => void = () => undefined;

    const close = (reason?: CloseReason) => {
      if (closed) return;
      closed = true;
      for (const t of timers) clearTimeout(t); // clears intervals too (Node)
      unsubscribe();
      this.forget(stream);
      if (!response.writableEnded) {
        if (reason !== undefined) response.write(`event: closed\ndata: ${JSON.stringify({ reason })}\n\n`);
        response.end();
      }
    };
    const stream: Stream = { userId: principal.sub, close };

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    // nginx: do not buffer this response (T-B2-04).
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    const send = (doc: OperationDocument) => {
      if (closed) return;
      if (doc.seq > lastSent) {
        lastSent = doc.seq;
        response.write(`id: ${doc.seq}\nevent: operation\ndata: ${JSON.stringify(toView(doc))}\n\n`);
      }
      if (isTerminal(doc.state)) close();
    };
    let reading = false;
    let again = false;
    const read = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        do {
          again = false;
          const doc = await this.operations.get(op._id);
          if (doc === null) close();
          else send(doc);
        } while (again && !closed);
      } finally {
        reading = false;
      }
    };
    const refresh = () => {
      read().catch((e: unknown) => {
        this.logger.warn({ 'event.dataset': 'mish.operations', err: e }, 'SSE refresh failed');
      });
    };

    this.remember(stream);
    request.on('close', () => close());
    unsubscribe = this.operations.onChange(op._id, () => refresh());
    // Fallback for changes this process did not see (another instance); the in-process notification is immediate.
    timers.push(setInterval(() => refresh(), this.config.OPERATION_POLL_S * 1000));
    timers.push(
      setInterval(() => {
        if (!closed) response.write(': keep-alive\n\n');
      }, this.config.SSE_HEARTBEAT_S * 1000),
    );
    if (principal.expiresAt !== undefined) {
      const expiresAtMs = principal.expiresAt * 1000;
      const arm = () => {
        const left = expiresAtMs - Date.now();
        if (left <= 0) return close('expired');
        timers.push(setTimeout(arm, Math.min(left, MAX_TIMER_MS)));
      };
      arm();
      if (closed) return;
    }
    send(op);
    // The loaded snapshot may be older than a change that happened before we subscribed.
    if (!closed) refresh();
  }

  /** Open streams of a user (tests, diagnostics). */
  openStreams(userId: string): number {
    return this.streams.get(userId)?.length ?? 0;
  }

  onApplicationShutdown(): void {
    for (const list of [...this.streams.values()]) for (const s of [...list]) s.close();
  }

  private remember(stream: Stream): void {
    const list = this.streams.get(stream.userId) ?? [];
    list.push(stream);
    this.streams.set(stream.userId, list);
    while (list.length > this.config.SSE_MAX_STREAMS_PER_USER) list[0]?.close('superseded');
  }

  private forget(stream: Stream): void {
    const list = this.streams.get(stream.userId);
    if (list === undefined) return;
    const i = list.indexOf(stream);
    if (i >= 0) list.splice(i, 1);
    if (list.length === 0) this.streams.delete(stream.userId);
  }
}

function parseLastEventId(header: string | string[] | undefined): number {
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined || !/^\d{1,15}$/.test(value)) return 0;
  return Number(value);
}
