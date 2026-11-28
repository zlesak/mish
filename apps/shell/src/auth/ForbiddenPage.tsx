import { Link } from 'react-router';
import { problemMessage, useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';

/**
 * 403 page: the user is signed in but lacks the route's role. Text = the catalog text of the API's ROLE_REQUIRED, so
 * the page and a refused request say the same. (Content a student may not see is a 404 instead, D7.)
 */
export function ForbiddenPage() {
  const { t, i18n } = useTranslation('shell');
  return (
    <ShellPage title={t('forbidden.title')}>
      <p>{problemMessage(i18n, { code: 'ROLE_REQUIRED' })}</p>
      <p>
        <Link to="/">{t('forbidden.home')}</Link>
      </p>
    </ShellPage>
  );
}
