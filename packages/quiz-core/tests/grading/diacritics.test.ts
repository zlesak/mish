// Diacritics in open answers (ASM-094, QZ-092): an answer that differs from an accepted one only in the accents of its
// letters counts, unless the question requires them.
import { describe, expect, it } from 'vitest';
import { createAttemptPlan } from '../../src/attempt/plan.js';
import { seededRng } from '../../src/attempt/rng.js';
import { toStudentQuestions } from '../../src/attempt/student.js';
import { grade, resultView } from '../../src/grading/index.js';
import { hintHasAnswer, matchOpenAnswer, parseQuiz } from '../../src/index.js';
import { counterIds, snap } from '../fixtures.js';

const quiz = (acceptableAnswers: string[], exactMatch = false, requireDiacritics?: boolean) => ({
  name: 'K',
  description: 'd',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [
    {
      questionId: 'o',
      type: 'OPEN_TEXT' as const,
      questionText: 'x',
      points: 3,
      ...(requireDiacritics === undefined ? {} : { requireDiacritics }),
      key: { acceptableAnswers, exactMatch },
    },
  ],
});

function graded(text: string, ...of: Parameters<typeof quiz>) {
  const s = snap(quiz(...of));
  return grade(s, createAttemptPlan(s, seededRng('d')), [{ questionId: 'o', answer: { type: 'OPEN_TEXT', text } }]);
}

describe('ASM-094: the scoring table', () => {
  it.each([
    // given, accepted, exact match, points when diacritics are not required, points when they are
    ['pánev', 'pánev', false, 3, 3],
    ['panev', 'pánev', false, 3, 0],
    ['pánév', 'pánev', false, 3, 0],
    ['PANEV', 'pánev', false, 3, 0],
    ['PÁNEV', 'pánev', false, 3, 3],
    ['  drsna cara ', 'drsná čára', false, 3, 0],
    ['drsnacara', 'drsná čára', false, 0, 0],
    ['kost', 'pánev', false, 0, 0],
    ['panve', 'pánev', false, 0, 0],
    ['Panev', 'Pánev', true, 3, 0],
    ['panev', 'Pánev', true, 0, 0],
    ['Musculus soleus', 'Mūsculus sóleus', false, 3, 0],
    // a mark that is not an accent of a letter is another character
    ['a = b', 'a ≠ b', false, 0, 0],
    // only Latin and Greek letters have accents to forgive: й is not и, ё is not е
    ['мои', 'мой', false, 0, 0],
    ['все', 'всё', false, 0, 0],
    ['αρτηρια', 'αρτηρία', false, 3, 0],
    // a letter of its own is not an accented one
    ['lokiec', 'łokieć', false, 0, 0],
  ])('%j against %j (exact %s): %i off, %i required', (given, accepted, exact, off, on) => {
    expect(graded(given, [accepted], exact).totalScore).toBe(off);
    expect(graded(given, [accepted], exact, false).totalScore).toBe(off);
    expect(graded(given, [accepted], exact, true).totalScore).toBe(on);
  });

  it('accepted answers that differ only in diacritics: each counts as itself, and no other spelling is offered', () => {
    for (const given of ['sádlo', 'sadlo']) {
      expect(graded(given, ['sádlo', 'sadlo'], false, true).totalScore).toBe(3);
      expect(matchOpenAnswer(given, ['sádlo', 'sadlo'], false)).toEqual({ kind: 'same' });
    }
    expect(graded('sadló', ['sádlo', 'sadlo'], false, true).totalScore).toBe(0);
    expect(matchOpenAnswer('sadló', ['sádlo', 'sadlo'], false)).toEqual({
      kind: 'diacritics',
      spellings: ['sádlo', 'sadlo'],
    });
  });

  it('QZ-092: the student is told beforehand; with hidden answers nothing of the key goes with it', () => {
    const s = snap(quiz(['KANAREK-pánev'], false, true));
    const plan = createAttemptPlan(s, seededRng('d'));
    expect(toStudentQuestions(s, plan)[0]).toMatchObject({ requireDiacritics: true });
    const view = resultView(graded('kanarek-panev', ['KANAREK-pánev'], false, true), { revealKey: false });
    expect(view.items[0]!.question).toMatchObject({ requireDiacritics: true });
    expect(JSON.stringify(view)).not.toContain('pánev');
    expect(Object.keys(view.items[0]!)).not.toContain('correctAnswer');
    const off = snap(quiz(['pánev']));
    expect(toStudentQuestions(off, createAttemptPlan(off, seededRng('d')))[0]).not.toHaveProperty('requireDiacritics');
  });

  it('a saved question keeps the choice only when it is on', () => {
    const saved = (on: boolean) => {
      const parsed = parseQuiz(quiz(['pánev'], false, on), { makeId: counterIds() });
      return parsed.ok ? parsed.quiz.questions[0] : undefined;
    };
    expect(saved(true)).toMatchObject({ requireDiacritics: true });
    expect(saved(false)).not.toHaveProperty('requireDiacritics');
  });

  it('a hint gives the answer away without diacritics only where they do not count', () => {
    expect(hintHasAnswer('Např. panev.', ['pánev'])).toBe(true);
    expect(hintHasAnswer('Např. panev.', ['pánev'], true)).toBe(false);
  });
});
