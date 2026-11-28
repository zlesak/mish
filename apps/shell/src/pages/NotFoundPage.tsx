import { Link } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';

export function NotFoundPage() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('notFound.title')}>
      <p>{t('notFound.text')}</p>
      <p>
        <Link to="/">{t('notFound.home')}</Link>
      </p>
    </ShellPage>
  );
}
