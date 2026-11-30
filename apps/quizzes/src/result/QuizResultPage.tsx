import type { ComponentType } from 'react';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';

/** Stage 1 placeholder of one finished attempt; the owner of this directory (M3-9) replaces it, App.tsx keeps importing `QuizResultPage`. */
export function QuizResultPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { t } = useTranslation('quiz-player');
  return (
    <Page title={t('result.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}
