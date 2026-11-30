import type { ComponentType } from 'react';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';

/** Stage 1 placeholder of Moje výsledky; the owner of this directory (M3-10) replaces it, App.tsx keeps importing `MyResultsPage`. */
export function MyResultsPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { t } = useTranslation('quiz-results');
  return (
    <Page title={t('results.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}
