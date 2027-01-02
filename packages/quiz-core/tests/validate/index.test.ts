import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_FINDINGS, QUIZ_LIMITS as L } from '../../src/limits/index.js';
import { counterIds, quizArb, sampleQuiz } from '../fixtures.js';
import type { Question, Quiz } from '../../src/types/index.js';
import { maxScore, parseQuiz, validateQuiz } from '../../src/validate/index.js';

const withQ = (i: number, patch: (q: Record<string, unknown>) => void): Quiz => {
  const quiz = structuredClone(sampleQuiz) as unknown as { questions: Record<string, unknown>[] };
  patch(quiz.questions[i]!);
  return quiz as unknown as Quiz;
};
const codes = (quiz: unknown) => validateQuiz(quiz).map((f) => `${f.pointer} ${f.code}`);
const at = (quiz: unknown, pointer: string) => validateQuiz(quiz).find((f) => f.pointer === pointer);

describe('validateQuiz – quiz', () => {
  it('a valid quiz with all six types has no findings', () => {
    expect(validateQuiz(sampleQuiz)).toEqual([]);
  });

  it('QZ-093: a date is in the years 2000 to 2999 UTC, whatever its offset says', () => {
    const due = (dueAt: string) => codes({ ...sampleQuiz, dueAt });
    expect(due('2000-01-01T00:00:00Z')).toEqual([]);
    expect(due('2999-12-31T23:59:59.999Z')).toEqual([]);
    for (const out of ['1999-12-31T23:59:59Z', '2999-12-31T23:59:00-01:00', '9999-12-31T23:59:00-01:00'])
      expect(due(out)).toEqual(['/dueAt QUIZ_DUE_INVALID']);
  });

  it('QZ-001: the name must not be blank; R42: at most 200', () => {
    expect(codes({ ...sampleQuiz, name: ' ' })).toEqual(['/name QUIZ_NAME_EMPTY']);
    expect(at({ ...sampleQuiz, name: 'x'.repeat(201) }, '/name')).toEqual({
      pointer: '/name',
      code: 'QUIZ_NAME_TOO_LONG',
      params: { max: 200 },
    });
    expect(codes({ ...sampleQuiz, name: 'x'.repeat(200) })).toEqual([]);
  });

  it('R42: lengths count code points (as JSON Schema maxLength)', () => {
    expect(codes({ ...sampleQuiz, name: '😀'.repeat(200) })).toEqual([]);
    expect(codes({ ...sampleQuiz, name: '😀'.repeat(201) })).toEqual(['/name QUIZ_NAME_TOO_LONG']);
  });

  it('QZ-002: the time limit is required, an integer 0..600 (0 = no limit)', () => {
    for (const ok of [0, 1, 600]) expect(codes({ ...sampleQuiz, timeLimit: ok })).toEqual([]);
    for (const bad of [-1, 601, null, 1.5, '5'])
      expect(at({ ...sampleQuiz, timeLimit: bad }, '/timeLimit')).toMatchObject({
        code: 'QUIZ_TIME_LIMIT_INVALID',
        params: { min: 0, max: 600 },
      });
  });

  it('QZ-003: the description is required (R42: on the server too) and at most 2000', () => {
    expect(codes({ ...sampleQuiz, description: '' })).toEqual(['/description QUIZ_DESCRIPTION_EMPTY']);
    expect(codes({ ...sampleQuiz, description: null })).toEqual(['/description QUIZ_DESCRIPTION_EMPTY']);
    expect(codes({ ...sampleQuiz, description: 'x'.repeat(2001) })).toEqual(['/description QUIZ_DESCRIPTION_TOO_LONG']);
  });

  it('R44: maxAttempts is null or 1..20', () => {
    for (const ok of [null, 1, 20]) expect(codes({ ...sampleQuiz, maxAttempts: ok })).toEqual([]);
    for (const bad of [0, 21, 2.5])
      expect(codes({ ...sampleQuiz, maxAttempts: bad })).toEqual(['/maxAttempts QUIZ_MAX_ATTEMPTS_INVALID']);
  });

  it('R47: showCorrectAnswers must be a boolean; QZ-004: chapterId a non-empty id or null', () => {
    expect(codes({ ...sampleQuiz, showCorrectAnswers: 'yes' })).toEqual(['/showCorrectAnswers QUIZ_SETTING_INVALID']);
    expect(codes({ ...sampleQuiz, chapterId: '' })).toEqual(['/chapterId QUIZ_CHAPTER_INVALID']);
    expect(codes({ ...sampleQuiz, chapterId: 'ch-1' })).toEqual([]);
  });

  it('QZ-005: at least one question; R42: at most 100 (elements of a longer list are not visited)', () => {
    expect(codes({ ...sampleQuiz, questions: [] })).toEqual(['/questions QUIZ_NO_QUESTIONS']);
    const many = Array.from({ length: 101 }, () => ({ broken: true }));
    expect(codes({ ...sampleQuiz, questions: many })).toEqual(['/questions QUIZ_TOO_MANY_QUESTIONS']);
  });
});

describe('validateQuiz – questions', () => {
  it('QZ-011: a finding names the question by its position from 1 and points into it', () => {
    expect(validateQuiz(withQ(1, (q) => (q['questionText'] = ' ')))).toEqual([
      { pointer: '/questions/1/questionText', code: 'QUESTION_TEXT_EMPTY', params: { question: 2 } },
    ]);
  });

  it('QZ-008: every question has a text; R42: at most 2000', () => {
    expect(codes(withQ(0, (q) => (q['questionText'] = 'x'.repeat(2001))))).toEqual([
      '/questions/0/questionText QUESTION_TEXT_TOO_LONG',
    ]);
  });

  it('QZ-007: points are a positive integer; R42: 1..100', () => {
    for (const bad of [0, 101, 1.5, null])
      expect(codes(withQ(0, (q) => (q['points'] = bad)))).toEqual(['/questions/0/points QUESTION_POINTS_INVALID']);
  });

  it('QZ-010: a question of an unknown type is refused', () => {
    expect(codes(withQ(0, (q) => (q['type'] = 'ESSAY')))).toEqual(['/questions/0/type QUESTION_TYPE_UNKNOWN']);
  });

  it('QZ-006 (R41): every question carries its key', () => {
    expect(codes(withQ(0, (q) => delete q['key']))).toEqual(['/questions/0/key QUESTION_KEY_MISSING']);
  });

  it('QZ-009: a key of another type is refused (its fields do not fit the question)', () => {
    expect(codes(withQ(0, (q) => (q['key'] = { correctOrder: ['s1'] })))).toEqual([
      '/questions/0/key/correctItemId KEY_ITEM_MISSING',
    ]);
  });

  it('QZ-012: choice, ordering and matching offer 2..20 items (R42), matching in both columns', () => {
    expect(codes(withQ(0, (q) => (q['options'] = [{ itemId: 's2', text: 'a' }])))).toEqual([
      '/questions/0/options QUESTION_TOO_FEW_OPTIONS',
    ]);
    const many = Array.from({ length: 21 }, (_, k) => ({ itemId: `x${k}`, text: 't' }));
    expect(codes(withQ(3, (q) => (q['items'] = many)))).toEqual(['/questions/3/items QUESTION_TOO_MANY_OPTIONS']);
    expect(codes(withQ(2, (q) => (q['rightItems'] = [{ itemId: 'r1', text: 'a' }])))).toEqual([
      '/questions/2/rightItems QUESTION_TOO_FEW_OPTIONS',
    ]);
  });

  it('R42: an item text is 1..500; R41: item ids are distinct valid ids', () => {
    expect(codes(withQ(0, (q) => ((q['options'] as { text: string }[])[1]!.text = 'x'.repeat(501))))).toEqual([
      '/questions/0/options/1/text OPTION_TEXT_TOO_LONG',
    ]);
    expect(codes(withQ(0, (q) => ((q['options'] as { text: string }[])[0]!.text = ' ')))).toEqual([
      '/questions/0/options/0/text OPTION_TEXT_EMPTY',
    ]);
    expect(codes(withQ(0, (q) => ((q['options'] as { itemId: string }[])[2]!.itemId = 's1')))).toEqual([
      '/questions/0/options/2/itemId ITEM_ID_INVALID',
    ]);
  });

  it('QZ-013: single choice needs its correct item, and it must exist', () => {
    expect(codes(withQ(0, (q) => (q['key'] = { correctItemId: 'nope' })))).toEqual([
      '/questions/0/key/correctItemId KEY_ITEM_UNKNOWN',
    ]);
    expect(codes(withQ(0, (q) => (q['key'] = { correctItemId: null })))).toEqual([
      '/questions/0/key/correctItemId KEY_ITEM_MISSING',
    ]);
  });

  it('QZ-014: multiple choice: at least one, none twice, all existing; the last option is fine', () => {
    const k = (ids: unknown) => codes(withQ(1, (q) => (q['key'] = { correctItemIds: ids })));
    expect(k(['m1', 'm1'])).toEqual(['/questions/1/key/correctItemIds KEY_ITEM_DUPLICATE']);
    expect(k([])).toEqual(['/questions/1/key/correctItemIds KEY_ITEMS_EMPTY']);
    expect(k(['m9'])).toEqual(['/questions/1/key/correctItemIds KEY_ITEM_UNKNOWN']);
    expect(k(['m3'])).toEqual([]);
  });

  it('QZ-016 (R41): the correct order holds every item exactly once', () => {
    const k = (order: unknown) => codes(withQ(3, (q) => (q['key'] = { correctOrder: order })));
    expect(k(['o1', 'o2'])).toEqual(['/questions/3/key/correctOrder ORDER_INCOMPLETE']);
    expect(k(['o1', 'o1', 'o2'])).toEqual(['/questions/3/key/correctOrder KEY_ITEM_DUPLICATE']);
    expect(k(['o1', 'o2', 'x'])).toEqual(['/questions/3/key/correctOrder KEY_ITEM_UNKNOWN']);
    expect(k(['o2', 'o3', 'o1'])).toEqual([]);
  });

  it('QZ-018 (R41): matching pairs every left item exactly once', () => {
    expect(codes(withQ(2, (q) => (q['key'] = { correctMatches: { l1: 'r2', l2: 'r3' } })))).toEqual([
      '/questions/2/key/correctMatches MATCHING_LEFT_NOT_ONCE',
    ]);
    // more right items than left ones (a distractor) is fine
    const extra = withQ(2, (q) => (q['rightItems'] = [...(q['rightItems'] as object[]), { itemId: 'r4', text: 'R4' }]));
    expect(codes(extra)).toEqual([]);
  });

  it('QZ-019: no right item is matched to two left items', () => {
    expect(codes(withQ(2, (q) => (q['key'] = { correctMatches: { l1: 'r1', l2: 'r1', l3: 'r2' } })))).toEqual([
      '/questions/2/key/correctMatches MATCHING_RIGHT_TWICE',
    ]);
  });

  it('QZ-020: matching key not empty, ids within the columns', () => {
    expect(codes(withQ(2, (q) => (q['key'] = { correctMatches: {} })))).toEqual([
      '/questions/2/key/correctMatches MATCHING_EMPTY',
    ]);
    expect(codes(withQ(2, (q) => (q['key'] = { correctMatches: { l1: 'r9', l2: 'r1', l3: 'r2' } })))).toEqual([
      '/questions/2/key/correctMatches KEY_ITEM_UNKNOWN',
    ]);
    expect(codes(withQ(2, (q) => (q['key'] = { correctMatches: { r1: 'l1', l2: 'r1', l3: 'r2' } })))).toEqual([
      '/questions/2/key/correctMatches KEY_ITEM_UNKNOWN',
    ]);
  });

  it('QZ-022: after the tidy at least one accepted answer remains; R42: 1..20 answers of 1..200', () => {
    const k = (key: unknown) => codes(withQ(4, (q) => (q['key'] = key)));
    expect(k({ acceptableAnswers: [], exactMatch: false })).toEqual([
      '/questions/4/key/acceptableAnswers OPEN_ANSWERS_EMPTY',
    ]);
    expect(k({ acceptableAnswers: Array.from({ length: 21 }, (_, i) => `a${i}`), exactMatch: false })).toEqual([
      '/questions/4/key/acceptableAnswers OPEN_ANSWERS_TOO_MANY',
    ]);
    expect(k({ acceptableAnswers: ['x'.repeat(201)], exactMatch: false })).toEqual([
      '/questions/4/key/acceptableAnswers/0 OPEN_ANSWER_TOO_LONG',
    ]);
  });

  it('R40: exactMatch is a required boolean (missing is an error, never defaulted)', () => {
    expect(codes(withQ(4, (q) => (q['key'] = { acceptableAnswers: ['a'] })))).toEqual([
      '/questions/4/key/exactMatch OPEN_EXACT_MATCH_MISSING',
    ]);
  });

  it('QZ-024 (R43): a texture question has a model, a texture and an area colour #rrggbb', () => {
    expect(codes(withQ(5, (q) => (q['modelId'] = '')))).toEqual(['/questions/5/modelId TEXTURE_REF_MISSING']);
    expect(codes(withQ(5, (q) => delete q['textureId']))).toEqual(['/questions/5/textureId TEXTURE_REF_MISSING']);
    expect(codes(withQ(5, (q) => (q['key'] = { areaId: '' })))).toEqual([
      '/questions/5/key/areaId TEXTURE_AREA_MISSING',
    ]);
    expect(codes(withQ(5, (q) => (q['key'] = { areaId: 'a/b' })))).toEqual(['/questions/5/key/areaId AREA_ID_INVALID']);
  });

  it('QZ-027: two questions with one id are refused (normalizeQuiz would have re-minted one)', () => {
    expect(codes(withQ(1, (q) => (q['questionId'] = 'q1')))).toEqual(['/questions/1/questionId QUESTION_ID_INVALID']);
  });
});

describe('validateQuiz – hostile input', () => {
  it('R42: never throws, whatever the body (TS-03)', () => {
    fc.assert(
      fc.property(fc.anything(), (v) => {
        expect(Array.isArray(validateQuiz(v))).toBe(true);
        expect(Array.isArray(validateQuiz({ ...sampleQuiz, questions: [v] }))).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });

  it('R42: findings are bounded even for a body full of errors', () => {
    const q = {
      type: 'MATCHING',
      questionId: 'x',
      questionText: '',
      points: 0,
      leftItems: [],
      rightItems: [],
      key: {},
    };
    const items = Array.from({ length: 20 }, () => ({ itemId: '$', text: '' }));
    const big = { ...q, leftItems: items, rightItems: items };
    const f = validateQuiz({ name: '', questions: Array.from({ length: 100 }, () => big) });
    expect(f.length).toBe(MAX_FINDINGS);
  });

  it('R42: a body with 50 000 questions (within 1 MiB) is normalized and refused with one finding', () => {
    const questions = Array.from({ length: 50_000 }, () => ({ type: 'OPEN_TEXT', questionText: 'x', points: 1 }));
    const r = parseQuiz({ ...sampleQuiz, questions } as never, { makeId: counterIds('h'), previous: sampleQuiz });
    expect(r).toEqual({
      ok: false,
      findings: [{ pointer: '/questions', code: 'QUIZ_TOO_MANY_QUESTIONS', params: { max: 100 } }],
    });
  });

  it('R42: a megabyte string is rejected without counting all of it', () => {
    expect(codes({ ...sampleQuiz, name: 'x'.repeat(L.quizBodyBytes) })).toEqual(['/name QUIZ_NAME_TOO_LONG']);
  });

  it('random valid quizzes pass, and stay valid through parseQuiz (normalize keeps them)', () => {
    fc.assert(
      fc.property(quizArb, ({ quiz }) => {
        expect(validateQuiz(quiz)).toEqual([]);
        const parsed = parseQuiz(quiz, { makeId: counterIds('z'), previous: quiz });
        expect(parsed.ok).toBe(true);
        if (parsed.ok) expect(parsed.quiz).toEqual(quiz);
      }),
      { numRuns: 300 },
    );
  });
});

describe('parseQuiz and maxScore', () => {
  it('parseQuiz returns findings for an invalid body', () => {
    const r = parseQuiz({ name: '', questions: [] }, { makeId: counterIds() });
    expect(r.ok).toBe(false);
  });

  it('QZ-032: max score is the sum of points; questions without points count 0', () => {
    expect(maxScore(sampleQuiz)).toBe(27);
    expect(maxScore({ questions: [{ points: 2 }, { points: 3 }, { points: null }] })).toBe(5);
    expect(maxScore({ questions: [] as Question[] })).toBe(0);
  });
});
