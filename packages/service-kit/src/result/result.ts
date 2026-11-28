/**
 * Expected failures are values (KD-02): a function that can fail in a way the caller must handle returns a `Result`,
 * and the type forces the caller to look at `ok`. Exceptions are left for states nobody expects (a bug, a lost
 * connection); the HTTP boundary turns both into a `Problem`.
 */
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
