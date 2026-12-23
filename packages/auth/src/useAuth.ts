import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getAuthClient } from './auth';
import type { AuthClient, AuthState } from './session';
import type { AuthUser, Role } from './token';

export interface UseAuth {
  state: AuthState;
  /** The signed-in user (also while the session is expired and waiting for re-login). */
  user: AuthUser | undefined;
  hasRole(role: Role): boolean;
  /** Full-page sign-in, back to `returnTo` (default: the current page). */
  signIn(returnTo?: string): Promise<void>;
  signOut: AuthClient['signOut'];
  /** Re-login in a popup without leaving the page (call from a click). */
  reauthenticate(): Promise<boolean>;
  dismissReauthentication(): void;
}

const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** The page's sign-in state (one session for the shell and every remote). Functions are stable across renders. */
export function useAuth(): UseAuth {
  const client = getAuthClient();
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  const user = state.status === 'signed-in' || state.status === 'expired' ? state.user : undefined;
  const hasRole = useCallback((role: Role) => user?.roles.includes(role) ?? false, [user]);
  const signIn = useCallback((returnTo?: string) => client.signIn(returnTo ?? here()), [client]);
  return useMemo(
    () => ({
      state,
      user,
      hasRole,
      signIn,
      signOut: client.signOut,
      reauthenticate: client.reauthenticate,
      dismissReauthentication: client.dismissReauthentication,
    }),
    [state, user, hasRole, signIn, client],
  );
}
