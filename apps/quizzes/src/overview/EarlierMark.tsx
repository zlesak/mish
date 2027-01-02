import type { QuizResultsOverviewQuestionsItemChangedItem as Part } from '@mish/api-client/assessment';
import { useTranslation } from '@mish/i18n';
import styles from './Overview.module.css';

/** Under the words of an earlier wording (ASM-080): its name and what differs from the current one. */
export function EarlierMark({ name, changed }: { name: string; changed: readonly Part[] | undefined }) {
  const { t } = useTranslation('quiz-results');
  const said: Record<Part, string> = {
    TYPE: t('overview.questions.part.TYPE'),
    QUESTION_TEXT: t('overview.questions.part.QUESTION_TEXT'),
    HINT: t('overview.questions.part.HINT'),
    OPTIONS: t('overview.questions.part.OPTIONS'),
    MODEL: t('overview.questions.part.MODEL'),
    CORRECT_ANSWER: t('overview.questions.part.CORRECT_ANSWER'),
  };
  const parts = changed?.map((p) => said[p]).join(', ');
  return (
    <span className={styles.earlier}>
      {' '}
      {name}
      {parts ? ` · ${t('overview.questions.changedParts', { parts })}` : null}
    </span>
  );
}
