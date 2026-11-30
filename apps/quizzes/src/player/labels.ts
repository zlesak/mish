import { useTranslation } from '@mish/i18n';
import type { QuestionType } from '@mish/api-client/assessment';

/** The name of a question type, as the card header shows it (player and result). */
export function useTypeLabel(): (type: QuestionType) => string {
  const { t } = useTranslation('quiz-player');
  return (type) => {
    switch (type) {
      case 'SINGLE_CHOICE':
        return t('type.SINGLE_CHOICE');
      case 'MULTIPLE_CHOICE':
        return t('type.MULTIPLE_CHOICE');
      case 'OPEN_TEXT':
        return t('type.OPEN_TEXT');
      case 'MATCHING':
        return t('type.MATCHING');
      case 'ORDERING':
        return t('type.ORDERING');
      case 'TEXTURE_CLICK':
        return t('type.TEXTURE_CLICK');
    }
  };
}
