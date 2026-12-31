import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createAttemptPlan,
  seededRng,
  type AttemptPlan,
  type ModelRef,
  type SnapshotQuestion,
} from '../../src/attempt/index.js';
import { quizArb, sampleModels, sampleQuiz, snap } from '../fixtures.js';
import { isEmptyAnswer } from '../../src/index.js';
import type { Answer } from '../../src/types/index.js';
import { grade, isCorrect, resultView, type GradeResult } from '../../src/grading/index.js';

const s = snap();
const plan = createAttemptPlan(s, seededRng('g'));
const letterOf = (color: string, p: AttemptPlan = plan) =>
  p.questions[5]!.letters!.find((l) => l.color === color)!.letter;

/** sampleModels with one area of `tex-1` recoloured (same id and name: R88 keeps the id). */
const recolouredModels = (from: string, to: string): ReadonlyMap<string, ModelRef> => {
  const m = sampleModels.get('model-1')!;
  return new Map([
    [
      'model-1',
      { ...m, areas: { 'tex-1': m.areas['tex-1']!.map((a) => (a.color === from ? { ...a, color: to } : a)) } },
    ],
  ]);
};

const allCorrect = (): { questionId: string; answer: Answer }[] => [
  { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 's2' } },
  { questionId: 'q2', answer: { type: 'MULTIPLE_CHOICE', itemIds: ['m3', 'm1'] } },
  { questionId: 'q3', answer: { type: 'MATCHING', matches: { l1: 'r2', l2: 'r3', l3: 'r1' } } },
  { questionId: 'q4', answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] } },
  { questionId: 'q5', answer: { type: 'OPEN_TEXT', text: '  mozeček ' } },
  { questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterOf('#aabbcc') } },
];
const one = (questionId: string, answer: unknown) =>
  grade(s, plan, [{ questionId, answer }]).items.find((i) => i.questionId === questionId)!;
const openQ = (acceptableAnswers: string[], exactMatch: boolean) => {
  const quiz = {
    ...sampleQuiz,
    questions: [
      {
        questionId: 'o',
        type: 'OPEN_TEXT' as const,
        questionText: 'x',
        points: 1,
        key: { acceptableAnswers, exactMatch },
      },
    ],
  };
  const sn = snap(quiz);
  return (text: string) =>
    grade(sn, createAttemptPlan(sn, seededRng('o')), [{ questionId: 'o', answer: { type: 'OPEN_TEXT', text } }])
      .items[0]!.outcome;
};

describe('grade – rules', () => {
  it('ASM-029: every type answered correctly gets all its points (27 / 27, 100 %)', () => {
    const r = grade(s, plan, allCorrect());
    expect(r.items.map((i) => i.outcome)).toEqual(Array(6).fill('correct'));
    expect(r.items.map((i) => i.points)).toEqual([2, 3, 4, 5, 6, 7]);
    expect([r.totalScore, r.maxScore, r.percentage]).toEqual([27, 27, 100]);
  });

  it('ASM-029: all or nothing – an almost correct answer gets 0', () => {
    expect(one('q3', { type: 'MATCHING', matches: { l1: 'r2', l2: 'r3', l3: 'r2' } }).points).toBe(0);
  });

  it('ASM-030: multiple choice compares sets – order of ticking does not matter, a subset is wrong', () => {
    expect(one('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m3', 'm1'] }).outcome).toBe('correct');
    expect(one('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m1'] }).outcome).toBe('incorrect');
    expect(one('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m1', 'm2', 'm3'] }).outcome).toBe('incorrect');
  });

  it('ASM-031: single choice – the chosen item must be the correct one', () => {
    expect(one('q1', { type: 'SINGLE_CHOICE', itemId: 's2' }).points).toBe(2);
    expect(one('q1', { type: 'SINGLE_CHOICE', itemId: 's1' }).points).toBe(0);
    expect(one('q1', { type: 'SINGLE_CHOICE', itemId: null }).outcome).toBe('incorrect');
  });

  it('ASM-032 (R41): matching – the whole map equals the key; a missing pair is wrong', () => {
    expect(one('q3', { type: 'MATCHING', matches: { l1: 'r2', l2: 'r3', l3: 'r1' } }).points).toBe(4);
    expect(one('q3', { type: 'MATCHING', matches: { l1: 'r2', l2: 'r3' } }).points).toBe(0);
  });

  it('ASM-033 (R41): ordering – the sequence of itemIds equals the key element by element (not as a set)', () => {
    expect(one('q4', { type: 'ORDERING', order: ['o3', 'o1', 'o2'] }).points).toBe(5);
    expect(one('q4', { type: 'ORDERING', order: ['o1', 'o3', 'o2'] }).points).toBe(0);
    expect(one('q4', { type: 'ORDERING', order: ['o3', 'o1'] }).points).toBe(0);
  });

  it('ASM-034 (R40): open answer without exact match – trimmed, any case; diacritics decide', () => {
    const g = openQ(['Mozeček', 'mozek'], false);
    expect(g('  mozeček  ')).toBe('correct');
    expect(g('  Mozek ')).toBe('correct');
    expect(g('mozecek')).toBe('incorrect');
  });

  it('ASM-035 (R40): open answer with exact match – trimmed, the case must fit too', () => {
    const g = openQ(['Mozek'], true);
    expect(g('mozek')).toBe('incorrect');
    expect(g(' Mozek ')).toBe('correct');
  });

  it('ASM-034: the same letters typed as composed or decomposed characters are equal (NFC)', () => {
    expect(openQ(['Mozeček'], true)('Mozeček')).toBe('correct');
  });

  it("ASM-036 (R50): the letter is translated through the attempt's mapping to the area colour", () => {
    expect(one('q6', { type: 'TEXTURE_CLICK', letter: letterOf('#aabbcc') }).points).toBe(7);
    expect(one('q6', { type: 'TEXTURE_CLICK', letter: letterOf('#112233') }).points).toBe(0);
    // the same letter means another area in another attempt
    const other = createAttemptPlan(s, seededRng('other-attempt'));
    const r = grade(s, other, [
      { questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterOf('#aabbcc', other) } },
    ]);
    expect(r.items[5]!.outcome).toBe('correct');
  });

  it('ASM-068 (R88): an attempt started after a recolour grades the same as one started before it', () => {
    const recoloured = snap(sampleQuiz, recolouredModels('#aabbcc', '#ddeeff'));
    const p2 = createAttemptPlan(recoloured, seededRng('after-recolour'));
    const after = grade(recoloured, p2, [
      { questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterOf('#ddeeff', p2) } },
    ]);
    expect(after.items[5]!.outcome).toBe('correct');
    expect(one('q6', { type: 'TEXTURE_CLICK', letter: letterOf('#aabbcc') }).outcome).toBe('correct');
  });

  it('ASM-068: the chosen letter is graded by its area id, never by its colour', () => {
    // A snapshot whose two areas share a colour (snapshotForAttempt keeps one per colour; a stored one is not trusted).
    const q = s.questions[5]! as Extract<SnapshotQuestion, { type: 'TEXTURE_CLICK' }>;
    const twin: SnapshotQuestion = {
      ...q,
      areas: [
        { areaId: 'decoy', color: '#aabbcc', name: 'Návnada' },
        { areaId: 'area-aabbcc', color: '#aabbcc', name: 'Správná' },
      ],
    };
    const p: AttemptPlan = {
      questions: [
        {
          questionId: 'q6',
          letters: [
            { letter: 'A', color: '#aabbcc', areaId: 'decoy' },
            { letter: 'B', color: '#aabbcc', areaId: 'area-aabbcc' },
          ],
        },
      ],
    };
    expect(isCorrect(twin, p, { type: 'TEXTURE_CLICK', letter: 'B' })).toBe(true);
    expect(isCorrect(twin, p, { type: 'TEXTURE_CLICK', letter: 'A' })).toBe(false);
  });

  it('MOD-033 / AN-065: a texture item keeps the chosen and the key area of its own version (server only)', () => {
    const r = grade(s, plan, [{ questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterOf('#112233') } }]);
    expect(r.items[5]!.textureAreas).toEqual({
      chosen: { areaId: 'area-112233', name: 'KANAREK-AREA #112233' },
      correct: { areaId: 'area-aabbcc', name: 'KANAREK-AREA #aabbcc' },
    });
    expect(grade(s, plan, []).items[5]!.textureAreas).toEqual({
      chosen: null,
      correct: { areaId: 'area-aabbcc', name: 'KANAREK-AREA #aabbcc' },
    });
    expect(r.items[0]!).not.toHaveProperty('textureAreas');
    // R50: resultView never copies it; only names go out: of the key's area with the key, of the chosen one (ASM-071)
    expect(JSON.stringify(resultView(r, { revealKey: true }))).not.toMatch(/textureAreas|areaId|area-/);
    expect(JSON.stringify(resultView(r, { revealKey: false }))).not.toMatch(
      /textureAreas|KANAREK-AREA #aabbcc|areaId|"areaName"/,
    );
  });

  it('ASM-037: an answer of another type than the question is incorrect', () => {
    expect(one('q1', { type: 'OPEN_TEXT', text: 's2' })).toMatchObject({
      outcome: 'incorrect',
      points: 0,
      answer: null,
    });
  });

  it('ASM-038 (R45): every question in quiz order; an unanswered one is "unanswered", 0 points, no answer', () => {
    const r = grade(s, plan, [allCorrect()[0]!]);
    expect(r.items.map((i) => i.questionId)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5', 'q6']);
    expect(r.items[1]).toMatchObject({ outcome: 'unanswered', points: 0, maxPoints: 3, answer: null });
    expect([r.totalScore, r.maxScore]).toEqual([2, 27]);
  });

  it('ASM-052 (#250): a cleared answer of every type that can be cleared is unanswered, 0 points, no answer', () => {
    const cleared: [string, Answer][] = [
      ['q2', { type: 'MULTIPLE_CHOICE', itemIds: [] }],
      ['q3', { type: 'MATCHING', matches: {} }],
      ['q4', { type: 'ORDERING', order: [] }],
      ['q5', { type: 'OPEN_TEXT', text: '   ' }],
    ];
    for (const [questionId, answer] of cleared)
      expect(one(questionId, answer)).toMatchObject({ outcome: 'unanswered', points: 0, answer: null });
    const r = grade(s, plan, [allCorrect()[0]!, ...cleared.map(([questionId, answer]) => ({ questionId, answer }))]);
    expect([r.totalScore, r.items.filter((i) => i.outcome === 'unanswered').length]).toEqual([2, 5]);
  });

  it('ASM-052 (#250): a partial answer stays answered and incorrect (ASM-026, ASM-032)', () => {
    expect(one('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m1'] }).outcome).toBe('incorrect');
    expect(one('q3', { type: 'MATCHING', matches: { l1: 'r2' } }).outcome).toBe('incorrect');
    expect(one('q4', { type: 'ORDERING', order: ['o3'] }).outcome).toBe('incorrect');
    expect(one('q5', { type: 'OPEN_TEXT', text: 'x' }).outcome).toBe('incorrect');
  });

  it('ASM-039: answers to questions outside the quiz are ignored', () => {
    const r = grade(s, plan, [
      ...allCorrect(),
      { questionId: 'neznama-otazka', answer: { type: 'OPEN_TEXT', text: 'x' } },
    ]);
    expect(r.items).toHaveLength(6);
    expect(r.totalScore).toBe(27);
  });

  it('ASM-040: percentage = earned / max × 100 without rounding; 0 for a max of 0', () => {
    expect(grade(s, plan, [allCorrect()[1]!]).percentage).toBeCloseTo((3 / 27) * 100, 12);
    expect(grade({ questions: [], maxScore: 0 }, { questions: [] }, [])).toEqual({
      items: [],
      totalScore: 0,
      maxScore: 0,
      percentage: 0,
    });
  });

  it('ASM-041: of several answers to one question the first counts', () => {
    const r = grade(s, plan, [
      { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 's2' } },
      { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 's1' } },
    ]);
    expect(r.items[0]!.outcome).toBe('correct');
  });

  it('R45: the result item carries the question as the student saw it and the checked answer', () => {
    const st = grade(s, plan, allCorrect()).items[3]!;
    expect(st.question).toMatchObject({ type: 'ORDERING', items: expect.any(Array) });
    expect(st.question).not.toHaveProperty('key');
    expect(st.answer).toEqual({ type: 'ORDERING', order: ['o3', 'o1', 'o2'] });
  });
});

describe('isCorrect – direct use (exported, so it defends itself)', () => {
  it('ASM-037: an answer of another type is never correct, even without checkAnswer first', () => {
    const wrong = { type: 'OPEN_TEXT', text: 'x' } as Answer;
    for (const q of s.questions.filter((x) => x.type !== 'OPEN_TEXT')) expect(isCorrect(q, plan, wrong)).toBe(false);
    expect(isCorrect(s.questions[4]!, plan, { type: 'SINGLE_CHOICE', itemId: 's2' })).toBe(false);
  });

  it('ASM-032: an extra pair beyond the key is wrong', () => {
    const matches = { l1: 'r2', l2: 'r3', l3: 'r1', x: 'r1' };
    expect(isCorrect(s.questions[2]!, plan, { type: 'MATCHING', matches })).toBe(false);
  });

  it('ASM-036: a letter the attempt does not have is wrong', () => {
    expect(isCorrect(s.questions[5]!, plan, { type: 'TEXTURE_CLICK', letter: 'Q' })).toBe(false);
  });
});

describe('grade – generated (TS-03)', () => {
  const sampleArb = quizArb.chain(({ quiz, models }) =>
    fc
      .tuple(fc.constant(snap(quiz, models)), fc.string())
      .map(([sn, seed]) => ({ sn, plan: createAttemptPlan(sn, seededRng(seed)) })),
  );

  const answerArb = (q: SnapshotQuestion, p: AttemptPlan): fc.Arbitrary<unknown> => {
    switch (q.type) {
      case 'SINGLE_CHOICE':
        return fc.constantFrom(...q.options.map((o) => o.itemId)).map((itemId) => ({ type: q.type, itemId }));
      case 'MULTIPLE_CHOICE':
        return fc
          .subarray(q.options.map((o) => o.itemId))
          .chain((ids) => fc.shuffledSubarray(ids, { minLength: ids.length }))
          .map((itemIds) => ({ type: q.type, itemIds }));
      case 'ORDERING':
        return fc
          .oneof(fc.constant(q.key.correctOrder), fc.shuffledSubarray(q.items.map((i) => i.itemId)))
          .map((order) => ({ type: q.type, order }));
      case 'MATCHING':
        return fc
          .oneof(
            fc.constant(q.key.correctMatches),
            fc.dictionary(
              fc.constantFrom(...q.leftItems.map((i) => i.itemId)),
              fc.constantFrom(...q.rightItems.map((i) => i.itemId)),
            ),
          )
          .map((matches) => ({ type: q.type, matches }));
      case 'OPEN_TEXT':
        return fc
          .oneof(fc.constantFrom(...q.key.acceptableAnswers), fc.string({ maxLength: 4 }))
          .map((text) => ({ type: q.type, text }));
      case 'TEXTURE_CLICK': {
        const letters = p.questions.find((x) => x.questionId === q.questionId)!.letters!;
        return fc.constantFrom(...letters.map((l) => l.letter)).map((letter) => ({ type: q.type, letter }));
      }
    }
  };

  const withAnswers = sampleArb.chain(({ sn, plan: p }) =>
    fc.tuple(
      fc.constant(sn),
      fc.constant(p),
      fc.tuple(...sn.questions.map((q) => fc.option(answerArb(q, p), { nil: undefined }))),
    ),
  );

  it('ASM-033 / ASM-032 / ASM-030: ordering = sequence equality, matching = map equality, multiple = set equality', () => {
    fc.assert(
      fc.property(withAnswers, ([sn, p, answers]) => {
        const submitted = sn.questions.flatMap((q, k) =>
          answers[k] === undefined ? [] : [{ questionId: q.questionId, answer: answers[k] }],
        );
        const r = grade(sn, p, submitted);
        sn.questions.forEach((q, k) => {
          const a = answers[k] as { order: string[]; matches: Record<string, string>; itemIds: string[] } | undefined;
          const item = r.items[k]!;
          if (a === undefined) return expect(item.outcome).toBe('unanswered');
          // ASM-052 (#250): a cleared answer is unanswered
          if (isEmptyAnswer(answers[k] as Answer))
            return expect(item).toMatchObject({ outcome: 'unanswered', points: 0 });
          let expected: boolean;
          if (q.type === 'ORDERING') expected = JSON.stringify(a.order) === JSON.stringify(q.key.correctOrder);
          else if (q.type === 'MATCHING') {
            const sort = (m: Record<string, string>) => JSON.stringify(Object.entries(m).sort());
            expected = sort(a.matches) === sort(q.key.correctMatches);
          } else if (q.type === 'MULTIPLE_CHOICE')
            expected = JSON.stringify([...a.itemIds].sort()) === JSON.stringify([...q.key.correctItemIds].sort());
          else return;
          expect(item.outcome).toBe(expected ? 'correct' : 'incorrect');
          expect(item.points).toBe(expected ? q.points : 0);
        });
        expect(r.totalScore).toBe(r.items.reduce((sum, i) => sum + i.points, 0));
        expect(r.maxScore).toBe(sn.maxScore);
      }),
      { numRuns: 500 },
    );
  });

  it('the key itself, submitted as the answer, is always fully correct (100 %)', () => {
    fc.assert(
      fc.property(sampleArb, ({ sn, plan: p }) => {
        const r0 = grade(sn, p, []);
        const answers = r0.items.map((i) => ({
          questionId: i.questionId,
          answer:
            i.correctAnswer.type === 'OPEN_TEXT'
              ? { type: 'OPEN_TEXT', text: i.correctAnswer.acceptableAnswers[0] }
              : i.correctAnswer,
        }));
        const r = grade(sn, p, answers);
        expect(r.totalScore).toBe(r.maxScore);
        expect(r.percentage).toBe(100);
      }),
      { numRuns: 300 },
    );
  });

  it('grade is deterministic and never throws, whatever is submitted', () => {
    fc.assert(
      fc.property(
        sampleArb,
        fc.anything(),
        fc.array(fc.record({ questionId: fc.constantFrom('q0', 'q1', 'q2', 'x'), answer: fc.anything() })),
        ({ sn, plan: p }, junk, list) => {
          expect(grade(sn, p, junk as never).items).toHaveLength(sn.questions.length);
          const a = grade(sn, p, list);
          expect(grade(sn, p, list)).toEqual(a);
          expect(a.percentage).toBeGreaterThanOrEqual(0);
          expect(a.percentage).toBeLessThanOrEqual(100);
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('resultView (R47, ASM-044)', () => {
  const graded = grade(s, plan, allCorrect());

  it('ASM-044 (R47): without revealKey the key is absent – no correctAnswer and no key text anywhere', () => {
    const v = resultView(graded, { revealKey: false });
    expect(v.items.every((i) => !('correctAnswer' in i))).toBe(true);
    // ASM-071: the name of the chosen area is the answer's, not the key's, and is there without it.
    const { answerAreaName, ...texture } = v.items[5]!;
    expect(answerAreaName).toBe('KANAREK-AREA #aabbcc');
    expect(JSON.stringify([...v.items.slice(0, 5), texture])).not.toMatch(
      /KANAREK|correct[A-Z]|acceptableAnswers|"key"/,
    );
  });

  it("ASM-044 (R47): with revealKey every item carries the key in the student's terms", () => {
    const v = resultView(graded, { revealKey: true });
    expect(v.items.map((i) => i.correctAnswer)).toEqual([
      { type: 'SINGLE_CHOICE', itemId: 's2' },
      { type: 'MULTIPLE_CHOICE', itemIds: ['m1', 'm3'] },
      { type: 'MATCHING', matches: { l1: 'r2', l2: 'r3', l3: 'r1' } },
      { type: 'ORDERING', order: ['o3', 'o1', 'o2'] },
      { type: 'OPEN_TEXT', acceptableAnswers: ['Mozeček', 'KANAREK-1'], exactMatch: false },
      { type: 'TEXTURE_CLICK', letter: letterOf('#aabbcc'), areaName: 'KANAREK-AREA #aabbcc' },
    ]);
  });

  it('ASM-071: without a name a reader could see, the key of a texture question stays the letter alone', () => {
    const letter = { type: 'TEXTURE_CLICK', letter: letterOf('#aabbcc') };
    const stored = (textureAreas: unknown) => ({
      ...graded,
      items: graded.items.map((i) => (i.questionId === 'q6' ? { ...i, textureAreas } : i)),
    });
    for (const textureAreas of [
      undefined,
      { chosen: null, correct: null },
      { chosen: null, correct: { areaId: 'a' } },
      { chosen: null, correct: { areaId: 'a', name: '' } },
      { chosen: null, correct: { areaId: 'a', name: '  \u200B\u00AD ' } },
      { chosen: null, correct: { areaId: 'a', name: 7 } },
    ])
      expect(resultView(stored(textureAreas) as never, { revealKey: true }).items[5]!.correctAnswer).toEqual(letter);
  });

  it("ASM-071: the student's own area is named whether the key is revealed or not, and no other", () => {
    const wrong = [{ questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterOf('#112233') } }];
    for (const revealKey of [false, true]) {
      const items = resultView(grade(s, plan, wrong), { revealKey }).items;
      expect(items[5]!.answerAreaName).toBe('KANAREK-AREA #112233');
      expect(items.slice(0, 5).some((i) => 'answerAreaName' in i)).toBe(false);
      expect(items[5]!.answer).toEqual({ type: 'TEXTURE_CLICK', letter: letterOf('#112233') });
    }
    expect(JSON.stringify(resultView(grade(s, plan, wrong), { revealKey: false }))).not.toContain(
      'KANAREK-AREA #aabbcc',
    );
  });

  it('ASM-071: no name for no answer, or without one a reader could see', () => {
    expect(resultView(grade(s, plan, []), { revealKey: true }).items.some((i) => 'answerAreaName' in i)).toBe(false);
    for (const textureAreas of [
      undefined,
      { chosen: null, correct: null },
      { chosen: { areaId: 'a' }, correct: null },
      { chosen: { areaId: 'a', name: ' \u200B ' }, correct: null },
    ]) {
      const stored = {
        ...graded,
        items: graded.items.map((i) => (i.questionId === 'q6' ? { ...i, textureAreas } : i)),
      };
      expect('answerAreaName' in resultView(stored as never, { revealKey: false }).items[5]!).toBe(false);
    }
  });

  it('R47: only a literal true reveals the key', () => {
    expect(JSON.stringify(resultView(graded, { revealKey: 'yes' as never }))).not.toMatch(/correctAnswer|areaName/);
  });

  it('R47: the view is a whitelist – extra stored fields (keySnapshot, internals) never serialize', () => {
    const stored = {
      ...graded,
      keySnapshot: 'KANAREK-SNAP',
      items: graded.items.map((i) => ({
        ...i,
        internal: 'KANAREK-INT',
        question: { ...i.question, key: 'KANAREK-QK' },
        answer: i.answer && { ...i.answer, extra: 'KANAREK-ANS' },
      })),
    } as unknown as GradeResult;
    expect(JSON.stringify(resultView(stored, { revealKey: true }))).not.toMatch(/KANAREK-(SNAP|INT|QK|ANS)/);
  });

  it('ASM-043: the view needs only the stored result (no quiz), totals included', () => {
    const v = resultView(JSON.parse(JSON.stringify(graded)) as GradeResult, { revealKey: false });
    expect([v.totalScore, v.maxScore, v.percentage]).toEqual([27, 27, 100]);
    expect(v.items[5]!.question).toMatchObject({ type: 'TEXTURE_CLICK', letters: expect.any(Array) });
    expect(v.items.map((i) => i.question)).toEqual(graded.items.map((i) => i.question));
    expect(v.items.map((i) => i.answer)).toEqual(graded.items.map((i) => i.answer));
    expect(resultView(grade(s, plan, []), { revealKey: false }).items.every((i) => i.answer === null)).toBe(true);
  });
});
