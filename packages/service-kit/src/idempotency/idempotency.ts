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
import type { Collection, Db, MongoClient } from 'mongodb';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { isDuplicateKey } from '../outbox/relay';
import { ProblemException } from '../result/problem';
import { kitState, OPERATION_KEY, type OperationMetadata } from '../nest/decorators';
import { KIT_MONGO } from '../nest/tokens';

/**
 * `Idempotency-Key` (OPS-006, AS-04, docs/api/common.yaml IdempotencyKey): the same key from the same user with the same
 * request within 24 h returns the stored response (`Idempotent-Replay: true`) and writes nothing again; the same key
 * with a different request is 422 IDEMPOTENCY_KEY_MISMATCH. Required on operations whose repetition would harm (quiz
 * submission, uploads, long operations): missing → 400.
 *
 * Runs as an interceptor, i.e. after the guard: authorization comes first (AUTH-021), and a key never reveals another
 * user's response because the scope is (sub, key). Only successful (2xx) responses are stored; a failed attempt frees the
 * key so the client can retry.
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
    .createIndex({ createdAt: 1 }, { expireAfterSeconds: IDEMPOTENCY_TTL_S });
}

export const KIT_IDEMPOTENCY_OPTIONS = Symbol('mish.kit.idempotencyOptions');

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly waitMs: number;
  private readonly lockMs: number;

  constructor(
    private readonly reflector: Reflector,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_IDEMPOTENCY_OPTIONS) options: IdempotencyOptions,
  ) {
    this.waitMs = options.waitMs ?? 5_000;
    this.lockMs = options.lockMs ?? 60_000;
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
    let reserved = await this.reserve(records, id, principal.sub, operationId, print, token);
    const deadline = Date.now() + this.waitMs;
    while (!reserved) {
      const existing = await records.findOne({ _id: id });
      if (existing === null) {
        // Freed in between (the first attempt failed): try again to take it.
        reserved = await this.reserve(records, id, principal.sub, operationId, print, token);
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
        // The lock was not renewed (a live request renews it every lockMs/3): its request died. Take the key over.
        const taken = await records.updateOne(
          { _id: id, state: 'pending', lockedUntil: existing.lockedUntil },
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
    const heartbeat = setInterval(
      () =>
        void records
          .updateOne(mine, { $set: { lockedUntil: new Date(Date.now() + this.lockMs) } })
          .catch(() => undefined),
      Math.max(10, Math.floor(this.lockMs / 3)),
    );
    let body: unknown;
    try {
      body = await lastValueFrom(next.handle(), { defaultValue: undefined });
    } catch (e) {
      await records.deleteOne(mine);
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
    await records.updateOne(mine, { $set: { state: 'done', status, body: body === undefined ? null : body, headers } });
    return body;
  }

  private async reserve(
    records: Collection<IdempotencyRecord>,
    id: string,
    userId: string,
    operationId: string,
    print: string,
    token: string,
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
