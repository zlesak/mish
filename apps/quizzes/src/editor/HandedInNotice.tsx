import { useGetQuizResultsOverview } from '@mish/api-client/assessment';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';

/**
 * QZ-060 (#1059): before a question is changed the author knows that students have handed in, how many attempts and
 * what the results will show (ASM-080). The number is that of the results overview; nothing is said without one.
 */
export function HandedInNotice({ quizId }: { quizId: string }) {
  const { t } = useTranslation('quiz-editor');
  const count = useGetQuizResultsOverview({ quizId }, { query: { retry: false } }).data?.attemptCount;
  if (!count) return null;
  return (
    <Notification tone="info" title={t('handedIn.title', { count })}>
      {t('handedIn.text')}
    </Notification>
  );
}
