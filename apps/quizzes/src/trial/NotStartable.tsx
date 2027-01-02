// Its own file: the words are the quiz page's (namespace `quizzes`), the rest of the trial speaks `quiz-player`.
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';

/** QZ-080: the owner may try what students cannot start; why, in the words of the quiz page. */
export function NotStartable() {
  const { t } = useTranslation('quizzes');
  return (
    <Notification tone="warning" live="off" title={t('detail.teacher.repair.titlePublished')}>
      {t('detail.teacher.repair.textPublished')}
    </Notification>
  );
}
