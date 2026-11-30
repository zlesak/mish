import type { ComponentType } from 'react';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';

/** Stage 1 placeholder; stage 2 (M3-7) fills the quiz detail (student and teacher view). */
export function QuizDetail({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { t } = useTranslation('quizzes');
  return (
    <Page title={t('detail.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}
