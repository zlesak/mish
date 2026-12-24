import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { safeReturnTo, useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { AuthPending } from './AuthPending';
import { paths } from '../paths';
import { RETURN_PARAM } from './config';
import { SignInUnavailable } from './SignInUnavailable';
import { useSignInRedirect } from './useSignInRedirect';

/**
 * /sign-in: starts the sign-in and comes back to `?return=` (only a path of this origin); a signed-in user goes
 * there at once. Without a target of its own (none, or the landing page `/` the visitor signed in from) the user lands
 * on the overview (R54, #63); any other page they came from stays the target. Keycloak's redirect back to this path is finished in bootstrap before the router renders.
 */
export function SignInPage() {
  const { t } = useTranslation('shell');
  const { state } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const requested = safeReturnTo(params.get(RETURN_PARAM), window.location.origin);
  const returnTo = requested === paths.landing ? paths.dashboard : requested;
  // Replacing: this page only starts the sign-in, and Back from Keycloak goes to the page the person came from.
  const unavailable = useSignInRedirect(state.status === 'anonymous', returnTo, true);
  useEffect(() => {
    if (state.status === 'signed-in') void navigate(returnTo, { replace: true });
  }, [state.status, returnTo, navigate]);
  if (unavailable) return <SignInUnavailable />;
  return <AuthPending text={state.status === 'restoring' ? t('auth.checking') : t('signIn.redirecting')} />;
}
