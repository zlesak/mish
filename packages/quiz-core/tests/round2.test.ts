// DEVCR M3-2 round 1 findings (MAJOR-1…5, NIT-4/5/6), test-first.
import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  checkAnswer,
  createAttemptPlan,
  seededRng,
  snapshotForAttempt,
  toStudentQuestions,
} from '../src/attempt/index.js';
import { grade, isCorrect, resultView } from '../src/grading/index.js';
import { ID_PATTERN, isValidId } from '../src/limits/index.js';
import { normalizeQuiz } from '../src/normalize/index.js';
import { checkQuizRefs } from '../src/publish/index.js';
import { areasOf, counterIds, quizArb, sampleModels, sampleQuiz, snap } from './fixtures.js';
import type { Answer, Item, Quiz, QuizInput } from '../src/types/index.js';
import { parseQuiz, validateQuiz } from '../src/validate/index.js';

const sampleModelsRef = () => sampleModels.get('model-1')!;
const PROTO_NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'prototype', 'isPrototypeOf'];
const opts = () => ({ makeId: counterIds('n'), previous: sampleQuiz });

describe('MAJOR-1: normalizeQuiz / parseQuiz never throw on any JSON input', () => {
  it('R42: question types named like prototype properties are refused as unknown, not thrown', () => {
    for (const type of PROTO_NAMES) {
      const body = {
        ...sampleQuiz,
        questions: [{ type, questionText: 'x', points: 1, key: {} }],
      } as unknown as QuizInput;
      const r = parseQuiz(body, opts());
      expect(r).toEqual({
        ok: false,
        findings: [{ pointer: '/questions/0/type', code: 'QUESTION_TYPE_UNKNOWN', params: { question: 1 } }],
      });
    }
  });

  it('R42: a body that is not an object is QUIZ_INVALID (null, number, array, string)', () => {
    for (const body of [null, undefined, 1, 'x', [], true])
      expect(parseQuiz(body as never, opts())).toEqual({
        ok: false,
        findings: [{ pointer: '', code: 'QUIZ_INVALID' }],
      });
  });

  it('R42: parseQuiz never throws – whole body, inside questions, inside items and keys (TS-03)', () => {
    const anyQ = fc.oneof(
      fc.anything(),
      fc.record({
        type: fc.oneof(
          fc.constantFrom(
            'SINGLE_CHOICE',
            'MULTIPLE_CHOICE',
            'OPEN_TEXT',
            'MATCHING',
            'ORDERING',
            'TEXTURE_CLICK',
            ...PROTO_NAMES,
          ),
          fc.anything(),
        ),
        questionId: fc.oneof(fc.constantFrom(...PROTO_NAMES), fc.anything()),
        questionText: fc.anything(),
        points: fc.anything(),
        options: fc.oneof(fc.array(fc.anything()), fc.anything()),
        items: fc.oneof(fc.array(fc.anything()), fc.anything()),
        leftItems: fc.oneof(fc.array(fc.record({ itemId: fc.anything(), text: fc.anything() })), fc.anything()),
        rightItems: fc.anything(),
        key: fc.oneof(
          fc.dictionary(fc.constantFrom(...PROTO_NAMES, 'correctMatches', 'correctOrder'), fc.anything()),
          fc.anything(),
        ),
      }),
    );
    fc.assert(
      fc.property(fc.anything(), fc.array(anyQ, { maxLength: 4 }), (body, questions) => {
        expect(typeof parseQuiz(body as never, opts()).ok).toBe('boolean');
        const r = parseQuiz({ ...sampleQuiz, questions } as never, opts());
        expect(typeof r.ok).toBe('boolean');
        expect(() => normalizeQuiz({ ...sampleQuiz, questions } as never, opts())).not.toThrow();
      }),
      { numRuns: 3000 },
    );
  });
});

describe('MAJOR-2: reserved ids (main 30. 11., refines decision 2)', () => {
  it('R41: ids named like Object.prototype properties are invalid and re-minted', () => {
    for (const id of PROTO_NAMES) {
      expect(ID_PATTERN.test(id) && isValidId(id)).toBe(false);
      const body = { ...sampleQuiz, questions: [{ ...sampleQuiz.questions[0]!, questionId: id }] };
      const r = parseQuiz(body, { makeId: counterIds('n') });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.quiz.questions[0]!.questionId).toBe('n1');
    }
    expect(isValidId('q-1_A')).toBe(true);
  });

  it('R41: validateQuiz reports a reserved questionId or itemId that skipped normalization', () => {
    const q = structuredClone(sampleQuiz) as unknown as { questions: Record<string, unknown>[] };
    q.questions[0]!['questionId'] = 'constructor';
    (q.questions[1]!['options'] as { itemId: string }[])[0]!.itemId = 'toString';
    expect(validateQuiz(q).map((f) => `${f.pointer} ${f.code}`)).toEqual([
      '/questions/0/questionId QUESTION_ID_INVALID',
      '/questions/1/options/0/itemId ITEM_ID_INVALID',
      '/questions/1/key/correctItemIds KEY_ITEM_UNKNOWN',
    ]);
  });

  it('R41: makeId returning a reserved name is a programming error', () => {
    expect(() =>
      normalizeQuiz(
        { ...sampleQuiz, questions: [{ ...sampleQuiz.questions[0]!, questionId: undefined } as never] },
        { makeId: () => '__proto__' },
      ),
    ).toThrow();
  });
});

describe('MAJOR-3: the makeId contract (random, non-monotonic)', () => {
  it("R41: with random ids (randomUUID) sorting the student's items by itemId tells nothing about the key", () => {
    // the editor sends temporary ids in author order = correct order (QZ-017), the server mints random ones
    const n = 4;
    const body: QuizInput = {
      ...sampleQuiz,
      questions: [
        {
          type: 'ORDERING',
          questionText: 'x',
          points: 1,
          items: Array.from({ length: n }, (_, k) => ({ itemId: `t${k}`, text: `${k}` })),
          key: { correctOrder: Array.from({ length: n }, (_, k) => `t${k}`) },
        },
      ],
    };
    let same = 0;
    for (let k = 0; k < 1000; k++) {
      const r = parseQuiz(body, { makeId: () => randomUUID() });
      if (!r.ok) throw new Error('invalid');
      const q = r.quiz.questions[0] as Extract<Quiz['questions'][number], { type: 'ORDERING' }>;
      const sorted = [...q.items].sort((a, b) => (a.itemId < b.itemId ? -1 : 1)).map((i) => i.itemId);
      if (sorted.join() === q.key.correctOrder.join()) same++;
    }
    expect(same / 1000).toBeLessThanOrEqual(1 / 24 + 0.02);
  });
});

describe('MAJOR-4: the plan generator is a parameter (any CSPRNG-backed Rng works)', () => {
  it('R41: createAttemptPlan takes any Rng; a crypto-backed one gives a valid plan', () => {
    const s = snap();
    const plan = createAttemptPlan(s, () => Math.random());
    expect([...plan.questions[3]!.order!].sort()).toEqual(['o1', 'o2', 'o3']);
    expect(plan.questions[5]!.letters!.map((l) => l.letter)).toEqual(['A', 'B', 'C', 'D']);
  });
});

describe('MAJOR-5: TS-01 for ASM-026…028', () => {
  const s = snap();
  const plan = createAttemptPlan(s, seededRng('asm'));

  it('ASM-026 (R41): ordering items reach the student shuffled by the server; a partial order is a valid, incorrect answer', () => {
    const st = toStudentQuestions(s, plan)[3] as unknown as { items: Item[] };
    expect(st.items.map((i) => i.itemId)).toEqual(plan.questions[3]!.order);
    expect(checkAnswer(s, plan, 'q4', { type: 'ORDERING', order: ['o3', 'o1'] })).toEqual({
      ok: true,
      answer: { type: 'ORDERING', order: ['o3', 'o1'] },
    });
    expect(
      grade(s, plan, [{ questionId: 'q4', answer: { type: 'ORDERING', order: ['o3', 'o1'] } }]).items[3]!.outcome,
    ).toBe('incorrect');
  });

  it('ASM-027 (R41): a matching answer holds only the left items the student chose', () => {
    expect(checkAnswer(s, plan, 'q3', { type: 'MATCHING', matches: { l1: 'r2', l3: 'r1' } })).toEqual({
      ok: true,
      answer: { type: 'MATCHING', matches: { l1: 'r2', l3: 'r1' } },
    });
    expect(checkAnswer(s, plan, 'q3', { type: 'MATCHING', matches: null }).ok).toBe(false);
  });

  it("ASM-028 (R41): multiple choice sends the options' own itemIds (no positions)", () => {
    expect(checkAnswer(s, plan, 'q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m3'] }).ok).toBe(true);
    expect(checkAnswer(s, plan, 'q2', { type: 'MULTIPLE_CHOICE', itemIds: [2] }).ok).toBe(false);
    expect(checkAnswer(s, plan, 'q2', { type: 'MULTIPLE_CHOICE', itemIds: ['2'] }).ok).toBe(false);
  });
});

describe('NITs fixed in scope', () => {
  const s = snap();
  const plan = createAttemptPlan(s, seededRng('nit'));

  it('NIT-4 / QZ-048: checkQuizRefs finds the key area by its id', () => {
    const models = new Map([['model-1', { published: true, areas: { 'tex-1': areasOf(['#aabbcc']) } }]]);
    expect(checkQuizRefs(sampleQuiz, { models }, 'publish')).toEqual([]);
  });

  it('NIT-5 / R47: a stored student answer never serializes as a key (copied by its own shape)', () => {
    const g = grade(s, plan, [{ questionId: 'q5', answer: { type: 'OPEN_TEXT', text: 'x' } }]);
    const poisoned = {
      ...g,
      items: g.items.map((i) =>
        i.questionId === 'q5'
          ? { ...i, answer: { type: 'OPEN_TEXT', acceptableAnswers: ['KANAREK-9'], exactMatch: true } }
          : i,
      ),
    };
    expect(JSON.stringify(resultView(poisoned as never, { revealKey: false }))).not.toMatch(
      /KANAREK|acceptableAnswers/,
    );
  });

  it('NIT-6 / ASM-037: isCorrect refuses a wrong type for single choice and texture', () => {
    expect(isCorrect(s.questions[0]!, plan, { type: 'MULTIPLE_CHOICE', itemIds: ['s2'] } as Answer)).toBe(false);
    const letter = plan.questions[5]!.letters!.find((l) => l.color === '#aabbcc')!.letter;
    expect(isCorrect(s.questions[5]!, plan, { type: 'SINGLE_CHOICE', letter } as never)).toBe(false);
  });

  it('NIT-6 / R41: a NEW question never keeps itemIds of another stored question', () => {
    const body = { ...sampleQuiz, questions: [{ ...sampleQuiz.questions[0]!, questionId: undefined }] } as never;
    const r = parseQuiz(body, { previous: sampleQuiz, makeId: counterIds('x') });
    expect(
      r.ok && r.quiz.questions[0]!.type === 'SINGLE_CHOICE' && r.quiz.questions[0]!.options.map((o) => o.itemId),
    ).toEqual(['x2', 'x3', 'x4']);
  });

  it('random valid quizzes still pass after the reserved-id rule', () => {
    fc.assert(
      fc.property(quizArb, ({ quiz }) => {
        expect(validateQuiz(quiz)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});

describe('contract alignment (main 30. 11. after the M3-1 review)', () => {
  const s = snap();
  const plan = createAttemptPlan(s, seededRng('contract'));

  it('R43: the attempt model lists textures as { textureId, textureFileId, isPrimary } (AttemptModel)', () => {
    const st = toStudentQuestions(s, plan)[5] as unknown as { model: { textures: unknown[] } };
    expect(st.model.textures).toEqual([{ textureId: 'tex-1', textureFileId: 'tf-1', isPrimary: true }]);
  });

  it('R41: every student question carries its 1-based number in the attempt, in the result too', () => {
    expect(toStudentQuestions(s, plan).map((q) => q.number)).toEqual([1, 2, 3, 4, 5, 6]);
    const v = resultView(grade(s, plan, []), { revealKey: false });
    expect(v.items.map((i) => i.question.number)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('R50: a texture with more areas than three letters can name is not startable (AreaLetter ≤ 3 letters)', () => {
    const many = Array.from({ length: 18_279 }, (_, k) => `#${k.toString(16).padStart(6, '0')}`);
    const models = new Map([['model-1', { ...sampleModelsRef(), areas: { 'tex-1': areasOf([...many, '#aabbcc']) } }]]);
    const r = snapshotForAttempt(sampleQuiz, models);
    expect(r).toEqual({
      ok: false,
      findings: [
        { pointer: '/questions/5/textureId', code: 'TEXTURE_TOO_MANY_AREAS', params: { question: 6, max: 18_278 } },
      ],
    });
    const fits = new Map([
      ['model-1', { ...sampleModelsRef(), areas: { 'tex-1': areasOf([...many.slice(0, 18_277), '#aabbcc']) } }],
    ]);
    expect(snapshotForAttempt(sampleQuiz, fits).ok).toBe(true);
  });
});
