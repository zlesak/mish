import type { ComponentType } from 'react';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';

/** Stage 1 placeholder of the teacher's attempt overview; the owner of this directory (M3-10) replaces it, App.tsx keeps importing `QuizOverviewPage`. */
export function QuizOverviewPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { t } = useTranslation('quiz-results');
  return (
    <Page title={t('overview.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}
