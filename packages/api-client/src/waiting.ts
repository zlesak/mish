// Waiting for the server's answer to a save (#715). Time spent in an ended session does not count: every request is
// held then until the user signs in again, which is not the server's silence.
import { useEffect, useState } from 'react';
import { getAuthClient } from '@mish/auth';

/** A save with no answer yet: after this long the form says that it takes long. */
export const SAVE_SLOW_MS = 15_000;

function sessionEnded(): boolean {
  try {
    return getAuthClient().getState().status === 'expired';
  } catch {
    return false;
  }
}

/** Calls `then` after `ms` of waiting in a signed-in session; returns the stop. */
export function afterWaiting(ms: number, then: () => void): () => void {
  let waited = 0;
  const tick = setInterval(() => {
    waited = sessionEnded() ? 0 : waited + 1000;
    if (waited < ms) return;
    clearInterval(tick);
    then();
  }, 1000);
  return () => clearInterval(tick);
}

/** True once `waiting` has lasted {@link SAVE_SLOW_MS}. */
export function useTakesLong(waiting: boolean): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const stop = afterWaiting(SAVE_SLOW_MS, () => setLong(true));
    return () => {
      stop();
      setLong(false);
    };
  }, [waiting]);
  return long;
}
