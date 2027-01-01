// R18 risk (ADR 0004): polymorphic questions and keys (`oneOf` + `discriminator: type`, ADR 0006) from quiz.yaml are
// generated as discriminated unions, and their zod schemas validate each variant and refuse mixed ones.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { MultipleChoiceQuestion, Question, QuizItem } from '../src/generated/quizzes';
import { CreateQuizBody } from '../src/generated/quizzes.zod';

const base = { questionText: 'Kolik kostí má lebka?', points: 1 };
const ab = [
  { itemId: 'a', text: 'a' },
  { itemId: 'b', text: 'b' },
];
const quiz = (questions: unknown[]) => ({
  name: 'Lebka',
  description: 'Kosti lebky',
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions,
});
const many = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));
const openText = (key: unknown) => ({ ...base, type: 'OPEN_TEXT', key });
const okKey = { type: 'OPEN_TEXT', acceptableAnswers: ['22'], exactMatch: false };

describe('quiz.yaml polymorphism (type)', () => {
  it('TypeScript: Question narrows by type', () => {
    const narrow = (q: Question) => (q.type === 'MULTIPLE_CHOICE' ? q.options : undefined);
    expectTypeOf(narrow).returns.toEqualTypeOf<QuizItem[] | undefined>();
    expectTypeOf<Extract<Question, { type: 'MULTIPLE_CHOICE' }>>().toExtend<MultipleChoiceQuestion>();
  });

  it('zod accepts each question variant with its own fields and key', () => {
    const questions = [
      { ...base, type: 'MULTIPLE_CHOICE', options: ab, key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a'] } },
      { ...base, type: 'SINGLE_CHOICE', options: ab, key: { type: 'SINGLE_CHOICE', correctItemId: 'b' } },
      openText(okKey),
      {
        ...base,
        type: 'MATCHING',
        leftItems: ab,
        rightItems: [
          { itemId: 'c', text: 'c' },
          { itemId: 'd', text: 'd' },
        ],
        key: { type: 'MATCHING', correctMatches: { a: 'd', b: 'c' } },
      },
      { ...base, type: 'ORDERING', items: ab, key: { type: 'ORDERING', correctOrder: ['b', 'a'] } },
      {
        ...base,
        type: 'TEXTURE_CLICK',
        modelId: 'm1',
        textureId: 't1',
        key: { type: 'TEXTURE_CLICK', areaId: 'area-1' },
      },
    ];
    const parsed = CreateQuizBody.safeParse(quiz(questions));
    expect(parsed.error?.issues).toBeUndefined();
    expect(parsed.data?.questions.map((q) => q.type)).toEqual(questions.map((q) => q.type));
  });

  it.each([
    ['unknown type', { ...base, type: 'ESSAY', key: okKey }],
    ['variant without its required field', { ...base, type: 'MULTIPLE_CHOICE', key: okKey }],
    [
      // The minima are gone, a draft may be unfinished (QZ-070); the limits stay.
      'variant field over its maximum',
      {
        ...base,
        type: 'SINGLE_CHOICE',
        options: many(21, (i) => ({ itemId: `o${i}`, text: 'o' })),
        key: { type: 'SINGLE_CHOICE', correctItemId: 'o0' },
      },
    ],
    [
      'variant field of another type',
      { ...base, type: 'SINGLE_CHOICE', options: 'a', key: { type: 'SINGLE_CHOICE', correctItemId: 'a' } },
    ],
    ['no type', { ...base, key: okKey }],
    ['no key', { ...base, type: 'OPEN_TEXT' }],
    ['a key of another type (QZ-009)', openText({ type: 'SINGLE_CHOICE', correctItemId: 'a' })],
  ])('zod refuses a question with %s', (_name, question) => {
    expect(CreateQuizBody.safeParse(quiz([question])).success).toBe(false);
  });

  it('keys are polymorphic too: each variant with its fields, exactMatch required (R40)', () => {
    expect(CreateQuizBody.safeParse(quiz([openText(okKey)])).success).toBe(true);
    for (const acceptableAnswers of [many(21, String), [''], '22'])
      expect(CreateQuizBody.safeParse(quiz([openText({ ...okKey, acceptableAnswers })])).success).toBe(false);
    const { exactMatch: _dropped, ...noExactMatch } = okKey;
    expect(CreateQuizBody.safeParse(quiz([openText(noExactMatch)])).success).toBe(false);
  });
});
