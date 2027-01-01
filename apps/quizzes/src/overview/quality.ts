/**
 * The word for a discrimination index (AN-020): how well a question separates the stronger students from the weaker ones.
 * The usual classroom bands of item analysis: from 0.30 good, from 0.20 acceptable, from 0 weak, below 0 negative (the
 * weaker students did better than the stronger ones: the question is worth a look).
 */
export type DiscriminationLevel = 'good' | 'fair' | 'weak' | 'negative';

export function discriminationLevel(value: number): DiscriminationLevel {
  if (value >= 0.3) return 'good';
  if (value >= 0.2) return 'fair';
  if (value >= 0) return 'weak';
  return 'negative';
}

/** Below this many students the API sends no discrimination (AN-020). */
export const DISCRIMINATION_MIN_STUDENTS = 10;
/** Below this many students the API sends no wrong answers and no confusion matrix (AN-022, AN-023). */
export const DETAIL_MIN_STUDENTS = 5;

/**
 * The rows of a question table (ASM-080): every wording of one question carries the question's number; `earlier` counts
 * the wordings the quiz no longer has from 1, 0 = the current one.
 */
export function numbered<Q extends { questionId: string; wordingId: string; earlierWording: boolean }>(
  questions: readonly Q[],
): { question: Q; key: string; number: number; earlier: number }[] {
  let number = 0;
  let earlier = 0;
  return questions.map((question, index) => {
    if (question.questionId !== questions[index - 1]?.questionId) {
      number += 1;
      earlier = 0;
    }
    if (question.earlierWording) earlier += 1;
    return {
      question,
      key: `${question.questionId}-${question.wordingId}`,
      number,
      earlier: question.earlierWording ? earlier : 0,
    };
  });
}
