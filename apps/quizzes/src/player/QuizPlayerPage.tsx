import type { ComponentType } from 'react';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';

/** Stage 1 placeholder of the attempt page; the owner of this directory (M3-9) replaces it, App.tsx keeps importing `QuizPlayerPage`. */
export function QuizPlayerPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  // The title is the one the anonymous notice shows too (App.tsx), kept in one namespace: quizzes.
  const { t } = useTranslation(['quiz-player', 'quizzes']);
  return (
    <Page title={t('quizzes:attempt.title')}>
      <Skeleton label={t('quiz-player:common.loading')} rows={3} />
    </Page>
  );
}
