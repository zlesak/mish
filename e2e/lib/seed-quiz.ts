// The seeded quiz of the e2e stack (M3-7 stage 2): what the warm-up creates for `seed:quiz` (lib/seeding.ts) and what
// the quizzes specs and steps read. Pure (no Playwright), so specs, steps and the seeder share the same names. A
// canary marker (KANAREK-1) belongs only in key fields; every text here is student-visible, so none carries it.
export const SEED_QUIZ_NAME = 'Ukázkový kvíz (e2e)';
export const SEED_QUIZ_DESCRIPTION = 'Kvíz, který e2e sada vytváří na začátku běhu.';

const item = (itemId: string, text: string) => ({ itemId, text });

/** `QuizInput` with one single-choice question (no model needed); `chapterId` links it to a chapter. */
export function quizInput(options: { name: string; chapterId?: string | null; timeLimit?: number }) {
  return {
    name: options.name,
    description: SEED_QUIZ_DESCRIPTION,
    chapterId: options.chapterId ?? null,
    timeLimit: options.timeLimit ?? 20,
    maxAttempts: 3,
    showCorrectAnswers: false,
    questions: [
      {
        type: 'SINGLE_CHOICE',
        questionText: 'Která kost je nejdelší v lidském těle?',
        points: 1,
        options: [item('a', 'Stehenní kost'), item('b', 'Holenní kost')],
        key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
      },
    ],
  };
}
