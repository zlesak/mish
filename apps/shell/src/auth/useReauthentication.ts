import { useState, useSyncExternalStore } from 'react';
import { focusSignin, useAuth } from '@mish/auth';

/** Why a re-login did not end signed in: the window (`popup`) or the sign-in service (`unavailable`). */
export type Failure = 'popup' | 'unavailable' | undefined;

interface Attempt {
  busy: boolean;
  failed: Failure;
  /** How many have ended. */
  ended: number;
}

// One sign-in at a time, and the dialog and the notice both follow it: the one that started it may be gone when it ends.
let attempt: Attempt = { busy: false, failed: undefined, ended: 0 };
const listeners = new Set<() => void>();
const tell = (next: Attempt) => {
  attempt = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** "Sign in again" of the dialog and of the notice; call `signInAgain` from the click. */
export function useReauthentication() {
  const { reauthenticate } = useAuth();
  const { busy, failed, ended } = useSyncExternalStore(subscribe, () => attempt);
  // Not what had ended before this one appeared.
  const [before] = useState(() => attempt.ended);
  const signInAgain = () => {
    // A second window would close the first: the press brings that one to the front.
    if (attempt.busy) return focusSignin();
    tell({ ...attempt, busy: true, failed: undefined });
    let down = false;
    void reauthenticate(() => (down = true)).then((ok) =>
      tell({ busy: false, failed: ok ? undefined : down ? 'unavailable' : 'popup', ended: attempt.ended + 1 }),
    );
  };
  return { busy, failed: ended > before ? failed : undefined, signInAgain };
}
