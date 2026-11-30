import type { ComponentType } from 'react';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';

/** Stage 1 placeholder of the new quiz page; the owner of this directory (M3-8) replaces it, App.tsx keeps importing `QuizCreatePage`. */
export function QuizCreatePage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { t } = useTranslation('quiz-editor');
  return (
    <Page title={t('create.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}

export function QuizEditPage({ Page }: { Page: ComponentType<RemotePageProps> }) {
  const { t } = useTranslation('quiz-editor');
  return (
    <Page title={t('edit.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}
