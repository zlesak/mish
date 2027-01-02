// What the date of a quiz means for the reader (QZ-093): said on the quiz's page and before a start. Whether it has
// passed is the server's word (`pastDue`), not this device's clock.
import { useFormat, useTranslation } from '@mish/i18n';
import type { QuickQuiz } from '@mish/api-client/quizzes';

export const closedByDate = (quiz: Pick<QuickQuiz, 'pastDue' | 'closeAfterDue'>) =>
  quiz.pastDue === true && quiz.closeAfterDue === true;

export function DueNote({
  quiz,
  className,
}: {
  quiz: Pick<QuickQuiz, 'dueAt' | 'pastDue' | 'closeAfterDue'>;
  className?: string | undefined;
}) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  if (!quiz.dueAt) return null;
  const date = format.dateTime(quiz.dueAt);
  const text = quiz.pastDue
    ? quiz.closeAfterDue
      ? t('due.afterClosing', { date })
      : t('due.after', { date })
    : quiz.closeAfterDue
      ? t('due.beforeClosing', { date })
      : t('due.before', { date });
  return <p className={className}>{text}</p>;
}
