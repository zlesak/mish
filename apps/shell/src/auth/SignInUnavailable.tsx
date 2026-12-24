import { problemMessage, useTranslation } from '@mish/i18n';
import { ErrorView } from '../errors/ErrorView';
import { reloadForRetry } from '../errors/retry';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';

/** Keycloak is unreachable: the SERVICE_UNAVAILABLE text (an outage, not the user's fault, W4 follow-up), #64. */
export function SignInUnavailable() {
  const { t, i18n } = useTranslation('shell');
  return (
    <ErrorView
      title={t('signIn.title')}
      saysSignInOutage
      text={<span role="alert">{problemMessage(i18n, { code: 'SERVICE_UNAVAILABLE' })}</span>}
      hint={t('signIn.unavailableHint')}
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
