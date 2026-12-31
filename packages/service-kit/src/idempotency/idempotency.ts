import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  RequestMethod,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { ClientSession, Collection, Db, MongoClient } from 'mongodb';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { Logger } from '../logging/logger';
import { isDuplicateKey } from '../outbox/relay';
import { ProblemException } from '../result/problem';
import { kitState, OPERATION_KEY, type OperationMetadata } from '../nest/decorators';
import { KIT_LOGGER, KIT_MONGO } from '../nest/tokens';

/**
 * `Idempotency-Key` (OPS-006, AS-04, docs/api/common.yaml IdempotencyKey): the same key from the same user with the same
 * request within 24 h returns the stored response (`Idempotent-Replay: true`) and writes nothing again; the same key
 * with a different request is 422 IDEMPOTENCY_KEY_MISMATCH. Required on operations whose repetition would harm (quiz
 * submission, uploads, long operations): missing → 400.
 *
 * Runs as an interceptor, i.e. after the guard: authorization comes first (AUTH-021), and a key never reveals another
 * user's response because the scope is (sub, key). Only successful (2xx) responses are stored; a failed attempt frees the
 * key so the client can retry.
 *
 * Never a second item (#737): the handler's transaction notes on the key that it wrote (`noteIdempotentWrite`). Such a
 * key is never freed or taken over; when no response could be stored for it, a repeat is 409 REQUEST_ALREADY_DONE.
 * Writes on the key that the database does not take are tried again while the process runs.
 */
export const IDEMPOTENCY_COLLECTION = 'kit_idempotency';
export const IDEMPOTENCY_TTL_S = 24 * 3600;
export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENT_REPLAY_HEADER = 'Idempotent-Replay';
/** Contract: 8–128 chars of A–Z a–z 0–9 _ - (common.yaml). */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;
/** Headers of the original response that a replay repeats. */
const REPLAYED_HEADERS = ['location', 'retry-after'] as const;

export type IdempotencyMode = 'required' | 'optional';

interface IdempotencyRecord {
  _id: string;
  userId: string;
  operationId: string;
  fingerprint: string;
  state: 'pending' | 'done';
  /** A pending record older than this belongs to a request that died; the key may be taken over. */
  lockedUntil: Date;
  /** Who holds the pending key: the request that reserved it (or took it over). Fences its later writes. */
  lockToken?: string;
  /** Set by the transaction that stored what the request asked for. */
  written?: boolean;
  /** The id of what that transaction made (the operation, for a long one). */
  madeId?: string;
  status?: number;
  body?: unknown;
  headers?: Partial<Record<(typeof REPLAYED_HEADERS)[number], string>>;
  createdAt: Date;
}

export interface IdempotencyOptions {
  /** How long a concurrent duplicate waits for the first request to finish. */
  readonly waitMs?: number;
  /** How long a request holds its key while running. */
  readonly lockMs?: number;
  /** Pause before a failed write on the key is tried again. */
  readonly retryMs?: number;
}

/** About half an hour at the default pause; after that the key is left to its lock and TTL. */
const SETTLE_RETRIES = 900;

interface Reservation {
  readonly records: Collection<IdempotencyRecord>;
  readonly id: string;
  readonly token: string;
}

/** The key of the request being handled. */
const reservation = new AsyncLocalStorage<Reservation>();

/**
 * Call inside the transaction that stores what a request asks for, with its session: the note "written" commits with the
 * write or not at all. `made.id` is what a repeat is told when no answer was stored: the id the client reads it by (the
 * operation's, for a long one). Without an `Idempotency-Key` it does nothing. A request that lost its key to another one is
 * refused (503), so its transaction aborts.
 */
export async function noteIdempotentWrite(session: ClientSession, made: { id: string }): Promise<void> {
  const own = reservation.getStore();
  if (own === undefined) return;
  const noted = await own.records.updateOne(
    { _id: own.id, lockToken: own.token, state: 'pending' },
    { $set: { written: true, madeId: made.id } },
    { session },
  );
  if (noted.matchedCount === 0)
    throw new ProblemException({ code: 'INTERNAL_ERROR', status: 503, retryAfterSeconds: 1 });
}

/** Stable JSON: object keys sorted, so `{a,b}` and `{b,a}` are the same request. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function fingerprint(operationId: string, params: unknown, body: unknown): string {
  return createHash('sha256')
    .update(`${operationId}\n${canonicalJson(params)}\n${canonicalJson(body ?? null)}`)
    .digest('hex');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function ensureIdempotencyIndexes(db: Db): Promise<void> {
  await db
    .collection<IdempotencyRecord>(IDEMPOTENCY_COLLECTION)
    .createIndex({ createdAt: 1 }, { expireAfterSeconds: IDEMPOTENCY_TTL_S }, undefined);
}

export const KIT_IDEMPOTENCY_OPTIONS = Symbol('mish.kit.idempotencyOptions');

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly waitMs: number;
  private readonly lockMs: number;
  private readonly retryMs: number;

  constructor(
    private readonly reflector: Reflector,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_IDEMPOTENCY_OPTIONS) options: IdempotencyOptions,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {
    this.waitMs = options.waitMs ?? 5_000;
    this.lockMs = options.lockMs ?? 60_000;
    this.retryMs = options.retryMs ?? 2_000;
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const operation = this.reflector.getAllAndOverride<OperationMetadata | undefined>(OPERATION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (operation?.idempotency === undefined) return next.handle();
    return from(this.run(context, next, operation.operationId, operation.idempotency));
  }

  private async run(
    context: ExecutionContext,
    next: CallHandler,
    operationId: string,
    mode: IdempotencyMode,
  ): Promise<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const header = request.headers[IDEMPOTENCY_HEADER];
    const key = Array.isArray(header) ? header[0] : header;
    if (key === undefined || key === '') {
      if (mode === 'optional') return lastValueFrom(next.handle(), { defaultValue: undefined });
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: [{ pointer: '', code: 'IDEMPOTENCY_KEY_REQUIRED', params: { header: 'Idempotency-Key' } }],
      });
    }
    if (!IDEMPOTENCY_KEY.test(key)) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: [{ pointer: '', code: 'IDEMPOTENCY_KEY_INVALID', params: { header: 'Idempotency-Key' } }],
      });
    }
    const principal = kitState(request).principal;
    if (principal === undefined) throw new Error('Idempotency-Key on a route without authentication');
    const records = this.mongo.db().collection<IdempotencyRecord>(IDEMPOTENCY_COLLECTION);
    const id = createHash('sha256').update(`${principal.sub}\n${key}`).digest('hex');
    const print = fingerprint(operationId, { params: request.params, query: request.query }, request.body);
    const token = randomUUID();

    // Reserve the key; a duplicate finds the earlier record instead.
    const own: Reservation = { records, id, token };
    let reserved = await this.reserve(own, principal.sub, operationId, print);
    const deadline = Date.now() + this.waitMs;
    while (!reserved) {
      const existing = await records.findOne({ _id: id });
      if (existing === null) {
        // Freed in between (the first attempt failed): try again to take it.
        reserved = await this.reserve(own, principal.sub, operationId, print);
        continue;
      }
      if (existing.operationId !== operationId || existing.fingerprint !== print) {
        throw new ProblemException({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
      }
      if (existing.state === 'done') {
        for (const [name, value] of Object.entries(existing.headers ?? {})) response.setHeader(name, value);
        response.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
        if (existing.status !== undefined) response.status(existing.status);
        return existing.body;
      }
      if (existing.lockedUntil.getTime() < Date.now()) {
        // The record is this user's own (`_id` holds the `sub`), and the request the same (checked above).
        if (existing.written === true)
          throw new ProblemException({ code: 'REQUEST_ALREADY_DONE', params: { id: existing.madeId } });
        // The lock was not renewed (a live request renews it every lockMs/3): its request died. Take the key over.
        const taken = await records.updateOne(
          { _id: id, state: 'pending', lockedUntil: existing.lockedUntil, written: { $ne: true } },
          { $set: { lockedUntil: new Date(Date.now() + this.lockMs), lockToken: token } },
        );
        reserved = taken.modifiedCount === 1;
        continue;
      }
      if (Date.now() > deadline) {
        // The first request is still running; tell the client to retry shortly with the same key.
        throw new ProblemException({ code: 'INTERNAL_ERROR', status: 503, retryAfterSeconds: 1 });
      }
      await sleep(50);
    }

    // Heartbeat: a request that runs longer than lockMs (a 150 MB upload) keeps its key; only a dead one loses it
    // (DEVCR m2). Writes below are fenced by the token, so a request whose key was taken over changes nothing.
    const mine = { _id: id, state: 'pending' as const, lockToken: token };
    let beating: Promise<unknown> | undefined;
    const heartbeat = setInterval(
      () => {
        beating = records
          .updateOne(mine, { $set: { lockedUntil: new Date(Date.now() + this.lockMs) } })
          // eslint-disable-next-line mish/no-dropped-rejection -- the next heartbeat extends the lock; writes are fenced by token
          .catch(() => undefined);
      },
      Math.max(10, Math.floor(this.lockMs / 3)),
    );
    let body: unknown;
    try {
      body = await reservation.run(own, () => lastValueFrom(next.handle(), { defaultValue: undefined }));
    } catch (e) {
      clearInterval(heartbeat);
      // One already on its way must not lock the key again after it is let go.
      await beating;
      // Freed only if nothing was written: the server decides, after a commit still under way (a write conflict makes
      // the delete wait for it). A written key is let go at once, so a repeat is told and does not wait for the lock.
      await this.settle(async () => {
        await records.deleteOne({ ...mine, written: { $ne: true } });
        await records.updateOne(mine, { $set: { lockedUntil: new Date(0) } });
      });
      throw e;
    } finally {
      clearInterval(heartbeat);
    }
    const status = this.successStatus(context);
    const headers: IdempotencyRecord['headers'] = {};
    for (const name of REPLAYED_HEADERS) {
      const value = response.getHeader(name);
      if (value !== undefined) headers[name] = String(value);
    }
    // The work is done: the caller gets its answer also when the key cannot take it now.
    await this.settle(() =>
      records.updateOne(mine, { $set: { state: 'done', status, body: body === undefined ? null : body, headers } }),
    );
    return body;
  }

  /** A write on the key: tried now, and when the database does not take it, again until it does. */
  private async settle(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      this.logger.warn({ err: error }, 'idempotency key not updated; trying again');
      let left = SETTLE_RETRIES;
      const later = (): void => {
        if (left-- === 0) return;
        setTimeout(() => void write().catch(later), this.retryMs).unref();
      };
      later();
    }
  }

  private async reserve(
    { records, id, token }: Reservation,
    userId: string,
    operationId: string,
    print: string,
  ): Promise<boolean> {
    try {
      await records.insertOne({
        _id: id,
        userId,
        operationId,
        fingerprint: print,
        state: 'pending',
        lockedUntil: new Date(Date.now() + this.lockMs),
        lockToken: token,
        createdAt: new Date(),
      });
      return true;
    } catch (e) {
      if (isDuplicateKey(e)) return false;
      // The key may be stored and only the answer lost: it must not stay taken by a request that never ran.
      await this.settle(() => records.deleteOne({ _id: id, lockToken: token }));
      throw e;
    }
  }

  /** The status Nest will send for a successful call: @HttpCode, else 201 for POST and 200 otherwise. */
  private successStatus(context: ExecutionContext): number {
    const code = this.reflector.get<number | undefined>(HTTP_CODE_METADATA, context.getHandler());
    if (code !== undefined) return code;
    const method = this.reflector.get<RequestMethod | undefined>(METHOD_METADATA, context.getHandler());
    return method === RequestMethod.POST ? 201 : 200;
  }
}
