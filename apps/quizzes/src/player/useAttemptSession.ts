// The attempt's session (AttemptSession.ts) for a component: made once, started and stopped with the page, told what the
// browser says, and read as one snapshot.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { SIGN_OUT_CHECK_EVENT, type SignOutCheck } from '@mish/ui/leave-guard';
import { AttemptSession, type SessionOptions } from './AttemptSession';
import { playerClock } from './countdown';

const browser = {
  now: () => playerClock.now(),
  after: (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
  every: (fn, ms) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
  visible: () => document.visibilityState === 'visible',
  onSignOutCheck: (check) => {
    const listener = (event: Event) => check((event as CustomEvent<SignOutCheck>).detail);
    window.addEventListener(SIGN_OUT_CHECK_EVENT, listener);
    return () => window.removeEventListener(SIGN_OUT_CHECK_EVENT, listener);
  },
} satisfies Partial<SessionOptions>;

/** The attempt, its source and its queue are those of the first render; the handlers and `signedIn` are the latest. */
export function useAttemptSession(options: Omit<SessionOptions, keyof typeof browser>) {
  const [session] = useState(() => new AttemptSession({ ...options, ...browser }));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { onResult, onLeft, onWarning, signedIn } = options;
  // A layout effect: in place within the commit, before any input or response can reach the session.
  useLayoutEffect(() => session.setHandlers({ onResult, onLeft, onWarning }), [session, onResult, onLeft, onWarning]);
  useEffect(() => {
    session.start();
    const onVisibility = () => (document.visibilityState === 'hidden' ? session.away() : session.returned());
    const onFocus = () => session.returned();
    const onBlur = () => session.away();
    const onOnline = () => session.online();
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (session.losesOnUnload) event.preventDefault();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeunload', onBeforeUnload);
      session.stop();
    };
  }, [session]);
  useEffect(() => session.setSignedIn(signedIn), [session, signedIn]);
  return { session, snapshot };
}
