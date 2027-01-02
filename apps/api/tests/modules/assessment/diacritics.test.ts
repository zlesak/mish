// ASM-094: what is said of the choice about diacritics, and what leaves the server of the spelling.
import type { Question } from '@mish/quiz-core';
import { createAttemptPlan, seededRng, snapshotForAttempt } from '@mish/quiz-core/attempt';
import { grade } from '@mish/quiz-core/grading';
import { describe, expect, it } from 'vitest';
import { toResult, type ResultDocument } from '../../../src/modules/assessment/attempt';
import { wordingOfQuestion, wordingOfResult } from '../../../src/modules/assessment/wording';

const question = (requireDiacritics: boolean): Question => ({
  questionId: 'o',
  type: 'OPEN_TEXT',
  questionText: 'Kost?',
  points: 1,
  ...(requireDiacritics ? { requireDiacritics: true } : {}),
  key: { acceptableAnswers: ['KANAREK-pánev'], exactMatch: false },
});

function graded(requireDiacritics: boolean) {
  const snapshot = snapshotForAttempt(
    {
      name: 'K',
      description: 'd',
      chapterId: null,
      timeLimit: 0,
      maxAttempts: null,
      showCorrectAnswers: false,
      questions: [question(requireDiacritics)],
    },
    new Map(),
  );
  if (!snapshot.ok) throw new Error('no snapshot');
  return grade(snapshot.snapshot, createAttemptPlan(snapshot.snapshot, seededRng('d')), [
    { questionId: 'o', answer: { type: 'OPEN_TEXT', text: 'kanarek-panev' } },
  ]);
}

const result = (requireDiacritics: boolean, reveal: boolean) =>
  toResult(
    { ...graded(requireDiacritics), created: new Date(0), userId: 'u' } as unknown as ResultDocument,
    undefined,
    reveal,
  );

describe('diacritics in a result', () => {
  it.each([
    [false, 'correct'],
    [true, 'incorrect'],
  ])('required %s: the answer is %s; hidden answers carry nothing of the spelling', (required, outcome) => {
    const hidden = result(required, false);
    expect(hidden.items[0]!.outcome).toBe(outcome);
    expect('requireDiacritics' in hidden.items[0]!.question).toBe(required);
    expect(JSON.stringify(hidden)).not.toContain('pánev');
    expect(JSON.stringify(result(required, true))).toContain('KANAREK-pánev');
  });

  it('ASM-080: a changed choice is another wording of the question; off is the wording as before it', () => {
    const of = (required: boolean) => wordingOfResult(graded(required).items[0]!);
    expect(of(false).id).toBe(wordingOfQuestion(question(false)).id);
    expect(of(true).id).toBe(wordingOfQuestion(question(true)).id);
    expect(of(true).id).not.toBe(of(false).id);
    expect(of(false).parts.CORRECT_ANSWER).toBe(JSON.stringify([false, ['kanarek-pánev']]));
  });
});
