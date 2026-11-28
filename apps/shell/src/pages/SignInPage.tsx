import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';

/** Placeholder: PKCE sign-in comes with @mish/auth (#21, apps/shell/src/auth). */
export function SignInPage() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('signIn.title')}>
      <p>{t('signIn.pending')}</p>
    </ShellPage>
  );
}
