// R18 risk (ADR 0004): polymorphic questions and answers (`oneOf` + `discriminator: _class`) from quiz.yaml are
// generated as discriminated unions, and their zod schemas validate each variant and refuse mixed ones.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Question, MultipleChoiceQuestionData } from './generated/quizzes';
import { CreateQuizBody } from './generated/quizzes.zod';

const base = { questionText: 'Kolik kostí má lebka?', points: 1 };
const anAnswer = { _class: 'SingleChoiceAnswerData', type: 'SINGLE_CHOICE', correctIndex: 0 };
const quiz = (questions: unknown[], answers: unknown[] = [anAnswer]) => ({ name: 'Lebka', questions, answers });

describe('quiz.yaml polymorphism (_class)', () => {
  it('TypeScript: Question narrows by _class', () => {
    const narrow = (q: Question) => (q._class === 'MultipleChoiceQuestionData' ? q.options : undefined);
    expectTypeOf(narrow).returns.toEqualTypeOf<string[] | undefined>();
    expectTypeOf<
      Extract<Question, { _class: 'MultipleChoiceQuestionData' }>
    >().toEqualTypeOf<MultipleChoiceQuestionData>();
  });

  it('zod accepts each question variant with its own fields', () => {
    const questions = [
      { ...base, _class: 'MultipleChoiceQuestionData', type: 'MULTIPLE_CHOICE', options: ['a', 'b'] },
      { ...base, _class: 'SingleChoiceQuestionData', type: 'SINGLE_CHOICE', options: ['a', 'b'] },
      { ...base, _class: 'OpenTextQuestionData', type: 'OPEN_TEXT' },
      { ...base, _class: 'MatchingQuestionData', type: 'MATCHING', leftItems: ['a'], rightItems: ['b'] },
      { ...base, _class: 'OrderingQuestionData', type: 'ORDERING', items: ['a', 'b'] },
      { ...base, _class: 'TextureClickQuestionData', type: 'TEXTURE_CLICK', modelId: 'm1', textureId: 't1' },
    ];
    const parsed = CreateQuizBody.safeParse(quiz(questions));
    expect(parsed.error?.issues).toBeUndefined();
    expect(parsed.data?.questions.map((q) => q._class)).toEqual(questions.map((q) => q._class));
  });

  it.each([
    ['unknown _class', { ...base, _class: 'EssayQuestionData', type: 'OPEN_TEXT' }],
    ['_class and type of different variants', { ...base, _class: 'OpenTextQuestionData', type: 'SINGLE_CHOICE' }],
    ['variant without its required field', { ...base, _class: 'MultipleChoiceQuestionData', type: 'MULTIPLE_CHOICE' }],
    [
      'variant field below its minimum',
      { ...base, _class: 'SingleChoiceQuestionData', type: 'SINGLE_CHOICE', options: ['a'] },
    ],
    ['no _class', { ...base, type: 'OPEN_TEXT' }],
  ])('zod refuses a question with %s', (_name, question) => {
    expect(CreateQuizBody.safeParse(quiz([question])).success).toBe(false);
  });

  it('answers are polymorphic too: each variant with its key, mixed ones refused', () => {
    const q = [{ ...base, _class: 'OpenTextQuestionData', type: 'OPEN_TEXT' }];
    const ok = { _class: 'OpenTextAnswerData', type: 'OPEN_TEXT', acceptableAnswers: ['22'] };
    expect(CreateQuizBody.safeParse(quiz(q, [ok])).success).toBe(true);
    expect(CreateQuizBody.safeParse(quiz(q, [{ ...ok, acceptableAnswers: [] }])).success).toBe(false);
    expect(CreateQuizBody.safeParse(quiz(q, [{ ...ok, _class: 'SingleChoiceAnswerData' }])).success).toBe(false);
  });
});
