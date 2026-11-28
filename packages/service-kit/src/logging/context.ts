import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/** Per-request context that every log line picks up (AUD-006, AUD-007). `userId` is filled in after authentication. */
export interface RequestContext {
  readonly traceId: string;
  userId?: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function currentContext(): RequestContext | undefined {
  return requestContext.getStore();
}

/** AUD-006: accept the caller's X-Request-Id only if it is at most 64 chars of A–Z a–z 0–9 . _ -; otherwise a new UUID. */
const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

export function correlationId(header: string | readonly string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && REQUEST_ID.test(value) ? value : randomUUID();
}
