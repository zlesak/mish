import { problemMessage, useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';

/** Keycloak is unreachable: the SERVICE_UNAVAILABLE text (an outage, not the user's fault, W4 follow-up). */
export function SignInUnavailable() {
  const { t, i18n } = useTranslation('shell');
  return (
    <ShellPage title={t('signIn.title')}>
      <p role="alert">{problemMessage(i18n, { code: 'SERVICE_UNAVAILABLE' })}</p>
    </ShellPage>
  );
}
