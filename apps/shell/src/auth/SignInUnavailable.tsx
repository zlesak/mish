import { useAuth } from '@mish/auth';
import { problemMessage, useTranslation } from '@mish/i18n';
import { ErrorView } from '../errors/ErrorView';
import { reloadForRetry } from '../errors/retry';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';

/**
 * Keycloak is unreachable: the SERVICE_UNAVAILABLE text (an outage, not the user's fault, W4 follow-up), #64. Where the
 * browser lets the site keep no data (#841), the page says that and what to allow.
 */
export function SignInUnavailable() {
  const { t, i18n } = useTranslation('shell');
  const { state } = useAuth();
  const blocked = state.status === 'anonymous' && state.blocked === true;
  return (
    <ErrorView
      kind="sign-in-down"
      title={t('signIn.title')}
      saysSignInOutage
      text={
        <span role="alert">
          {blocked ? t('signIn.blockedText') : problemMessage(i18n, { code: 'SERVICE_UNAVAILABLE' })}
        </span>
      }
      hint={blocked ? t('signIn.blockedHint') : t('signIn.unavailableHint')}
    >
      <button type="button" className={`${actions.button} ${actions.primary}`} onClick={reloadForRetry}>
        {t('signIn.retry')}
      </button>
      <a className={`${actions.button} ${actions.secondary}`} href={paths.info}>
        {t('signIn.info')}
      </a>
    </ErrorView>
  );
}
