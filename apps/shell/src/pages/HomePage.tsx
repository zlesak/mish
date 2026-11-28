import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';

export function HomePage() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('home.title')}>
      <p>{t('home.intro')}</p>
    </ShellPage>
  );
}
