// zlesak/mish#1059, QZ-070: a draft may be unfinished; the shape and the limits hold for it as for any quiz.
import { describe, expect, it } from 'vitest';
import { checkQuizRefs, parseQuiz, quizModelIds, validateQuiz, type QuizInput } from '../../src/index.js';

let n = 0;
const makeId = () => `id${++n}`;
const item = (id: string, text = '') => ({ itemId: id, text });
const unfinished = (): QuizInput => ({
  name: 'Rozepsaný',
  description: '',
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [
    { type: 'SINGLE_CHOICE', questionText: '', points: 1, options: [item('a'), item('b')], key: { correctItemId: '' } },
    { type: 'MULTIPLE_CHOICE', questionText: 'Q', points: 1, options: [item('c', 'C')], key: { correctItemIds: [] } },
    { type: 'OPEN_TEXT', questionText: 'Q', points: 1, key: { acceptableAnswers: [''], exactMatch: false } },
    { type: 'MATCHING', questionText: 'Q', points: 1, leftItems: [], rightItems: [], key: { correctMatches: {} } },
    { type: 'ORDERING', questionText: 'Q', points: 1, items: [], key: { correctOrder: [] } },
    { type: 'TEXTURE_CLICK', questionText: 'Q', points: 1, modelId: '', textureId: '', key: { areaId: '' } },
  ],
});
const draft = (input: QuizInput) => parseQuiz(input, { makeId, draft: true });

describe('QZ-070: an unfinished draft', () => {
  it('is accepted as a draft and refused as a finished quiz, each missing part named', () => {
    const result = draft(unfinished());
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const codes = validateQuiz(result.quiz).map((f) => `${f.pointer} ${f.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        '/description QUIZ_DESCRIPTION_EMPTY',
        '/questions/0/questionText QUESTION_TEXT_EMPTY',
        '/questions/0/options/0/text OPTION_TEXT_EMPTY',
        '/questions/0/key/correctItemId KEY_ITEM_MISSING',
        '/questions/1/options QUESTION_TOO_FEW_OPTIONS',
        '/questions/2/key/acceptableAnswers OPEN_ANSWERS_EMPTY',
        '/questions/3/leftItems QUESTION_TOO_FEW_OPTIONS',
        '/questions/4/items QUESTION_TOO_FEW_OPTIONS',
        '/questions/5/modelId TEXTURE_REF_MISSING',
        '/questions/5/key/areaId TEXTURE_AREA_MISSING',
      ]),
    );
    expect(parseQuiz(unfinished(), { makeId }).ok).toBe(false);
  });

  it('may have no question yet', () => {
    expect(draft({ ...unfinished(), questions: [] }).ok).toBe(true);
  });

  it.each([
    ['a missing name', { name: ' ' }, 'QUIZ_NAME_EMPTY'],
    ['a description over the limit', { description: 'x'.repeat(2001) }, 'QUIZ_DESCRIPTION_TOO_LONG'],
    ['a time limit that is no number', { timeLimit: -1 }, 'QUIZ_TIME_LIMIT_INVALID'],
  ])('is still refused for %s', (_, over, code) => {
    const result = draft({ ...unfinished(), ...over });
    expect(result.ok ? [] : result.findings.map((f) => f.code)).toEqual([code]);
  });

  it('keeps the limits of a list that is too short and the keys that point elsewhere', () => {
    const result = draft({
      ...unfinished(),
      questions: [
        {
          type: 'SINGLE_CHOICE',
          questionText: 'Q',
          points: 0,
          options: [item('a', 'x'.repeat(501))],
          key: { correctItemId: 'elsewhere' },
        },
        {
          type: 'TEXTURE_CLICK',
          questionText: 'Q',
          points: 1,
          modelId: 'm'.repeat(65),
          textureId: '',
          key: { areaId: '$x' },
        },
      ],
    });
    expect(result.ok ? [] : result.findings.map((f) => f.code)).toEqual([
      'QUESTION_POINTS_INVALID',
      'OPTION_TEXT_TOO_LONG',
      'KEY_ITEM_UNKNOWN',
      'TEXTURE_REF_MISSING',
      'AREA_ID_INVALID',
    ]);
  });

  it('asks the models module about nothing that is not chosen yet', () => {
    const result = draft(unfinished());
    if (!result.ok) throw new Error('fixture');
    expect(quizModelIds(result.quiz)).toEqual([]);
    expect(checkQuizRefs(result.quiz, { models: new Map() }, 'publish')).toEqual([]);
  });

  it('judges the chosen model of a question without a texture or an area yet', () => {
    const texture = { type: 'TEXTURE_CLICK' as const, questionText: 'Q', points: 1, key: { areaId: '' } };
    const result = draft({ ...unfinished(), questions: [{ ...texture, modelId: 'm', textureId: '' }] });
    if (!result.ok) throw new Error('fixture');
    const models = new Map([['m', { published: false, areas: {} }]]);
    expect(checkQuizRefs(result.quiz, { models }, 'save')).toEqual([]);
    expect(checkQuizRefs(result.quiz, { models }, 'publish').map((f) => f.code)).toEqual(['MODEL_NOT_PUBLISHED']);
  });
});

describe('QZ-070: a matching question is never stored with items the editor would not show', () => {
  const matching = (leftItems: ReturnType<typeof item>[], rightItems: ReturnType<typeof item>[]): QuizInput => ({
    ...unfinished(),
    questions: [{ type: 'MATCHING', questionText: 'Q', points: 1, leftItems, rightItems, key: { correctMatches: {} } }],
  });

  it('refuses left items that no pair holds, in a draft too', () => {
    const result = draft(matching([item('a'), item('b')], [item('c'), item('d')]));
    expect(result.ok ? [] : result.findings.map((f) => f.code)).toEqual(['MATCHING_EMPTY']);
  });

  it('accepts right items alone', () => {
    expect(draft(matching([], [item('c'), item('d')])).ok).toBe(true);
  });
});
