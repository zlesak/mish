import { useState } from 'react';
import { useAuth } from '@mish/auth';

/** Why a re-login did not end signed in: the window (`popup`) or the sign-in service (`unavailable`). */
export type Failure = 'popup' | 'unavailable' | undefined;

/** "Sign in again" of the dialog and of the notice; call `signInAgain` from the click. */
export function useReauthentication() {
  const { reauthenticate } = useAuth();
  const [failed, setFailed] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const signInAgain = () => {
    setBusy(true);
    setFailed(undefined);
    let down = false;
    void reauthenticate(() => (down = true)).then((ok) => {
      setBusy(false);
      if (!ok) setFailed(down ? 'unavailable' : 'popup');
    });
  };
  return { busy, failed, signInAgain };
}
