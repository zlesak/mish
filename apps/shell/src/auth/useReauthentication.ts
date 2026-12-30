import { useState, useSyncExternalStore } from 'react';
import { canSignIn, focusSignin, useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';

/**
 * Why a re-login does not end signed in: the window (`popup`), the sign-in service (`unavailable`), or a browser that
 * lets the site keep no data any more (`blocked`), where none can.
 */
export type Failure = 'popup' | 'unavailable' | 'blocked' | undefined;

/** What the dialog and the notice say about it. */
export function useFailureText(failed: Failure): string | undefined {
  const { t } = useTranslation('shell');
  if (failed === 'blocked') return `${t('signIn.blockedText')} ${t('signIn.blockedHint')}`;
  if (failed === 'unavailable') return t('session.unavailable');
  return failed ? t('session.failed') : undefined;
}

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
  // Asked on every render: the person may forbid it, or allow it again, while this is shown.
  const blocked = !canSignIn();
  const signInAgain = () => {
    // No window that could not end signed in. Told anew, so that what is shown says why.
    if (!canSignIn()) return tell({ ...attempt });
    // A second window would close the first: the press brings that one to the front.
    if (attempt.busy) return focusSignin();
    tell({ ...attempt, busy: true, failed: undefined });
    let down = false;
    void reauthenticate(() => (down = true)).then((ok) =>
      tell({ busy: false, failed: ok ? undefined : down ? 'unavailable' : 'popup', ended: attempt.ended + 1 }),
    );
  };
  const said: Failure = blocked ? 'blocked' : ended > before ? failed : undefined;
  return { busy, failed: said, signInAgain };
}
