// #1045: the teacher's hint of an open question goes with the attempt; nothing of the key goes with it.
import { describe, expect, it } from 'vitest';
import { sampleQuiz, snap } from '../fixtures.js';
import { normalizeQuiz } from '../../src/normalize/index.js';
import { hintHasAnswer } from '../../src/validate/index.js';
import type { OpenTextQuestion, Quiz, QuizInput } from '../../src/types/index.js';
import { createAttemptPlan, seededRng, snapshotForAttempt, toStudentQuestions } from '../../src/attempt/index.js';
import { copyStudentQuestion } from '../../src/attempt/student.js';

const open: OpenTextQuestion = {
  questionId: 'q',
  type: 'OPEN_TEXT',
  questionText: 'x',
  points: 1,
  key: { acceptableAnswers: ['femur'], exactMatch: false },
};
const quiz = (placeholder?: string): Quiz => ({
  ...sampleQuiz,
  questions: [placeholder === undefined ? open : { ...open, placeholder }],
});
const studentOf = (q: Quiz) => {
  const result = snapshotForAttempt(q, new Map());
  if (!result.ok) throw new Error('no snapshot');
  return toStudentQuestions(result.snapshot, createAttemptPlan(result.snapshot, seededRng('a')))[0]!;
};

describe('the hint of an open question', () => {
  const normalized = (placeholder: string) =>
    (
      normalizeQuiz({ ...quiz(placeholder) } as unknown as QuizInput, { makeId: () => 'n' })
        .questions as unknown as OpenTextQuestion[]
    )[0]!;

  it('is trimmed like the other texts; a blank one (invisible characters too) is none', () => {
    expect(normalized('  latinsky \n').placeholder).toBe('latinsky');
    expect(normalized('  ')).not.toHaveProperty('placeholder');
    expect(normalized('\u200B\u00AD')).not.toHaveProperty('placeholder');
  });

  it('reaches the student and the copy for a result, with exactly these keys and nothing of the answer', () => {
    const question = studentOf(quiz('latinsky'));
    for (const q of [question, copyStudentQuestion(question)]) {
      expect(Object.keys(q).sort()).toEqual(['number', 'placeholder', 'points', 'questionId', 'questionText', 'type']);
      expect(q).toMatchObject({ placeholder: 'latinsky' });
      expect(JSON.stringify(q)).not.toContain('femur');
    }
  });

  it('a snapshot without it (no hint, or an attempt started before) gives the question without the field', () => {
    expect(studentOf(quiz())).not.toHaveProperty('placeholder');
    expect(snap().questions.filter((q) => 'placeholder' in q)).toEqual([]);
  });

  it.each([
    ['latinsky, např. femur', ['femur'], true],
    ['Odpověď: FEMUR.', ['femur'], true],
    ['odpověď je stehenní   kost', ['stehenní kost'], true],
    ['uveďte v cm', ['c'], false],
    ['v metrech', ['metr'], false],
    ['napište femur', ['fémur'], false],
    ['výsledek (3,5)', ['3,5'], true],
    ['', ['femur'], false],
    ['něco', ['', '  '], false],
  ])('%j holds one of %j: %s', (hint, answers, expected) => {
    expect(hintHasAnswer(hint, answers)).toBe(expected);
  });
});
