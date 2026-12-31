import type { QuizResultItem } from '@mish/api-client/assessment';
import { foldAnswer } from '@mish/quiz-core';

const bare = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');

/**
 * Whether an open answer failed on diacritics alone. It needs the accepted answers, which the server sends only when the
 * right answers may be shown: with hidden answers nothing is said (it would tell the answer but for its accents).
 */
export function onlyDiacriticsWrong(item: QuizResultItem): boolean {
  const { answer, correctAnswer: correct } = item;
  if (item.outcome !== 'incorrect' || answer?.type !== 'OPEN_TEXT') return false;
  if (correct?.type !== 'OPEN_TEXT' || !('acceptableAnswers' in correct)) return false;
  const exact = correct.exactMatch === true;
  const given = foldAnswer(answer.text, exact);
  return correct.acceptableAnswers.some((accepted) => {
    const wanted = foldAnswer(accepted, exact);
    return wanted !== given && bare(wanted) === bare(given);
  });
}
