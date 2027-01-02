import type { QuizResultItem } from '@mish/api-client/assessment';
import { matchOpenAnswer } from '@mish/quiz-core';

/**
 * The accepted spellings an open answer differs from only in diacritics (ASM-094), by the comparison grading uses. It
 * needs the accepted answers, which the server sends only when the right answers may be shown: with hidden answers
 * nothing is said (it would tell the answer but for its accents). Of a correct item they are the right spelling, of an
 * incorrect one the only fault.
 */
export function diacriticsOnly(item: QuizResultItem): readonly string[] {
  const { answer, correctAnswer: correct } = item;
  if (item.outcome === 'unanswered' || answer?.type !== 'OPEN_TEXT') return [];
  if (correct?.type !== 'OPEN_TEXT' || !('acceptableAnswers' in correct)) return [];
  const match = matchOpenAnswer(answer.text, correct.acceptableAnswers, correct.exactMatch === true);
  return match.kind === 'diacritics' ? match.spellings : [];
}
