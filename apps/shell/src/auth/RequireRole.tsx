import type { ReactNode } from 'react';
import { useAuth, type Role } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { AuthPending } from './AuthPending';
import { ForbiddenPage } from './ForbiddenPage';
import { SessionExpiredNotice } from './SessionExpiredNotice';
import { SignInUnavailable } from './SignInUnavailable';
import { useSignInRedirect } from './useSignInRedirect';

/**
 * Route guard (shell-provided, `RemoteAppProps.RequireRole`): anonymous → straight to Keycloak and back here; signed
 * in without the role → 403 page; an expired session keeps the page (and anything typed into it) under the re-login
 * dialog. When the sign-in service has just not answered, the page says so instead of leaving again: after a failed
 * return that would go round in a loop. Hiding is not protection: the API checks every request (AUTH-012).
 */
export function RequireRole({ role, children }: { role?: Role | undefined; children: ReactNode }) {
  const { t } = useTranslation('shell');
  const { state, hasRole } = useAuth();
  const anonymous = state.status === 'anonymous';
  const down = state.status === 'anonymous' && state.unavailable === true;
  const failed = useSignInRedirect(anonymous && !down, undefined, true);
  if (state.status === 'restoring') return <AuthPending text={t('auth.checking')} />;
  if (anonymous) return down || failed ? <SignInUnavailable /> : <AuthPending text={t('signIn.redirecting')} />;
  if (role && !hasRole(role)) return <ForbiddenPage role={role} />;
  // Same tree shape with and without the notice: the page (and the form state in it) must not remount.
  return (
    <>
      {state.status === 'expired' && state.dismissed === true ? <SessionExpiredNotice /> : null}
      {children}
    </>
  );
}
