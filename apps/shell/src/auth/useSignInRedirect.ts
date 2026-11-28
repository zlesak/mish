import { useEffect, useState } from 'react';
import { describeError, useAuth } from '@mish/auth';

/**
 * Leaves for Keycloak once `active` turns true. False → true when Keycloak cannot be reached (its discovery document
 * does not load): the page then says the service is unavailable instead of waiting forever.
 */
export function useSignInRedirect(active: boolean, returnTo?: string): boolean {
  const { signIn } = useAuth();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    signIn(returnTo).catch((error: unknown) => {
      console.warn('sign-in could not start', describeError(error));
      setFailed(true);
    });
  }, [active, returnTo, signIn]);
  return failed;
}
