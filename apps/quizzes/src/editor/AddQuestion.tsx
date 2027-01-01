import { useTranslation } from '@mish/i18n';
import { QUESTION_TYPES, QUIZ_LIMITS, type QuestionType } from '@mish/quiz-core';
import { MoreMenu } from '@mish/remote-kit/more-menu';
import { typeLabel } from './findingText';

/** "Přidat otázku": one quiet button that offers the types. */
export function AddQuestion({ total, onAdd }: { total: number; onAdd: (type: QuestionType) => void }) {
  const { t } = useTranslation('quiz-editor');
  return (
    <MoreMenu
      label={t('questions.add.button')}
      text={t('questions.add.button')}
      isDisabled={total >= QUIZ_LIMITS.questionsMax}
      actions={QUESTION_TYPES.map((type) => ({ label: typeLabel(t, type), run: () => onAdd(type) }))}
    />
  );
}
