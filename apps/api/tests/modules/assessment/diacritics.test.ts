// ASM-094: what is said of the choice about diacritics, and what leaves the server of the spelling.
import type { Question } from '@mish/quiz-core';
import { createAttemptPlan, seededRng, snapshotForAttempt } from '@mish/quiz-core/attempt';
import { grade } from '@mish/quiz-core/grading';
import { describe, expect, it } from 'vitest';
import { toResult, type ResultDocument } from '../../../src/modules/assessment/attempt';
import { analyseQuestions, FirstAttemptCollector } from '../../../src/modules/assessment/item-analysis';
import { OverviewAccumulator } from '../../../src/modules/assessment/overview';
import { differences, wordingOfQuestion, wordingOfResult } from '../../../src/modules/assessment/wording';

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
    expect(differences(of(true), of(false))).toEqual(['DIACRITICS']);
    expect(of(false).parts.CORRECT_ANSWER).toBe(JSON.stringify([false, ['kanarek-pánev']]));
  });

  it('ASM-080: each row of the overview says whether it required diacritics', () => {
    const row = (required: boolean) => {
      const acc = new OverviewAccumulator('q');
      acc.add({ ...graded(required), userId: 'u', name: 'K', created: new Date(0) });
      return acc.result().questions[0]!;
    };
    expect(row(true).requireDiacritics).toBe(true);
    expect(row(false)).not.toHaveProperty('requireDiacritics');
  });

  it.each([
    [true, 'pánév'],
    [false, 'panev'],
  ])('AN-022: a frequent wrong answer, diacritics required %s, is shown as %j', (required, shown) => {
    const first = new FirstAttemptCollector();
    for (let i = 0; i < 5; i += 1) {
      first.add({
        userId: `u${i}`,
        percentage: 0,
        created: new Date(i),
        attemptNumber: 1,
        completion: 'submitted',
        items: [
          {
            questionId: 'o',
            outcome: 'incorrect',
            question: { type: 'OPEN_TEXT', ...(required ? { requireDiacritics: true } : {}) },
            answer: { type: 'OPEN_TEXT', text: ' Pánév ' },
            correctAnswer: { type: 'OPEN_TEXT', exactMatch: false },
          },
        ],
      });
    }
    expect(analyseQuestions(first).get('o')!.wrongAnswers).toEqual([{ kind: 'text', text: shown, count: 5 }]);
  });
});

describe('QZ-094: the place in the text is no part of a question’s wording', () => {
  it('a chosen or changed subchapter leaves the wording the same and stays out of the attempt’s snapshot', () => {
    const placed = { ...question(false), subchapterId: 'sub-1' } as Question;
    expect(wordingOfQuestion(placed).id).toBe(wordingOfQuestion(question(false)).id);
    const snapshot = snapshotForAttempt(
      {
        ...{ name: 'K', description: 'd', chapterId: null, timeLimit: 0, maxAttempts: null },
        showCorrectAnswers: false,
        questions: [placed],
      },
      new Map(),
    );
    expect(JSON.stringify(snapshot)).not.toContain('sub-1');
  });
});
