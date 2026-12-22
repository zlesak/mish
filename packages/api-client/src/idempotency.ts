// The `Idempotency-Key` of a create (common.yaml IdempotencyKey, #524): one key per logical create. Sending the same
// request again after a lost answer reuses it, so the server answers with what it already stored instead of creating a
// second one; a changed request is a new create with a new key (the old one would be 422 IDEMPOTENCY_KEY_MISMATCH).
// The server stores only 2xx answers (a refused attempt frees its key) and forgets a key after 24 h.
import { useState } from 'react';
import { isApiError } from './problem';

export interface IdempotencyKey {
  /** The key for `request` (what tells this create apart from another one, as JSON). */
  keyFor(request: unknown): string;
  /** The create's outcome is known: the next one is a new create, even of the same request. */
  done(): void;
  /** The attempt failed: the key stays for a retry, unless the server says it belongs to another request. */
  failed(error: unknown): void;
}

export function createIdempotencyKey(): IdempotencyKey {
  let held: { request: string; key: string } | null = null;
  return {
    keyFor(request) {
      const json = JSON.stringify(request);
      if (held?.request !== json) held = { request: json, key: crypto.randomUUID() };
      return held.key;
    },
    done() {
      held = null;
    },
    failed(error) {
      if (isApiError(error) && error.code === 'IDEMPOTENCY_KEY_MISMATCH') held = null;
    },
  };
}

/** One {@link IdempotencyKey} for the life of a form (or dialog). */
export function useIdempotencyKey(): IdempotencyKey {
  const [key] = useState(createIdempotencyKey);
  return key;
}
