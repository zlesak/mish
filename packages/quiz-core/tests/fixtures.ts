// Test data: one hand-written quiz with all six types and fast-check arbitraries for random valid quizzes (TS-03).
// Low-entropy markers only (KANAREK-1 in key texts, gitleaks lesson).
import fc from 'fast-check';
import { snapshotForAttempt } from '../src/attempt/snapshot.js';
import type { AttemptSnapshot, ModelRef } from '../src/attempt/types.js';
import type { ModelArea } from '../src/publish/index.js';
import type { Item, Question, Quiz } from '../src/types/index.js';

export const counterIds = (prefix = 'id') => {
  let n = 0;
  return () => `${prefix}${++n}`;
};

const it = (itemId: string, text: string): Item => ({ itemId, text });

/** All six types, points 2..7 (ASM-029 example). */
/** The stable area id the fixtures give a colour (the server mints random ones, R88). */
export const areaIdOf = (color: string): string => `area-${color.slice(1).toLowerCase()}`;
/**
 * Areas of a texture in the fixtures: id from the colour, a name no student may see during an attempt (R50: the
 * tests grep the serialized attempt for `KANAREK-AREA`).
 */
export const areasOf = (colors: readonly string[]): ModelArea[] =>
  colors.map((color) => ({ areaId: areaIdOf(color), color, name: `KANAREK-AREA ${color}` }));

export const sampleQuiz: Quiz = {
  name: 'Kost',
  description: 'Popis',
  chapterId: null,
  timeLimit: 15,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [
    {
      questionId: 'q1',
      type: 'SINGLE_CHOICE',
      questionText: 'Jedna',
      points: 2,
      options: [it('s1', 'a'), it('s2', 'b'), it('s3', 'c')],
      key: { correctItemId: 's2' },
    },
    {
      questionId: 'q2',
      type: 'MULTIPLE_CHOICE',
      questionText: 'Více',
      points: 3,
      options: [it('m1', 'a'), it('m2', 'b'), it('m3', 'c')],
      key: { correctItemIds: ['m1', 'm3'] },
    },
    {
      questionId: 'q3',
      type: 'MATCHING',
      questionText: 'Přiřaď',
      points: 4,
      leftItems: [it('l1', 'L1'), it('l2', 'L2'), it('l3', 'L3')],
      rightItems: [it('r1', 'R1'), it('r2', 'R2'), it('r3', 'R3')],
      key: { correctMatches: { l1: 'r2', l2: 'r3', l3: 'r1' } },
    },
    {
      questionId: 'q4',
      type: 'ORDERING',
      questionText: 'Seřaď',
      points: 5,
      items: [it('o1', 'kůže'), it('o2', 'sval'), it('o3', 'kost')],
      key: { correctOrder: ['o3', 'o1', 'o2'] },
    },
    {
      questionId: 'q5',
      type: 'OPEN_TEXT',
      questionText: 'Napiš',
      points: 6,
      key: { acceptableAnswers: ['Mozeček', 'KANAREK-1'], exactMatch: false },
    },
    {
      questionId: 'q6',
      type: 'TEXTURE_CLICK',
      questionText: 'Klikni',
      points: 7,
      modelId: 'model-1',
      textureId: 'tex-1',
      key: { areaId: areaIdOf('#aabbcc') },
    },
  ],
};

export const sampleModels: ReadonlyMap<string, ModelRef> = new Map([
  [
    'model-1',
    {
      fileId: 'file-1',
      version: 3,
      textures: [{ textureId: 'tex-1', textureFileId: 'tf-1', isPrimary: true }],
      areas: { 'tex-1': areasOf(['#112233', '#aabbcc', '#445566', '#778899']) },
    },
  ],
]);

const hex = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, '0')}`);
const word = fc.string({ unit: fc.constantFrom('a', 'B', 'č', 'Ž', 'x'), minLength: 1, maxLength: 6 });
const items = (prefix: string, n: number): Item[] =>
  Array.from({ length: n }, (_, k) => ({ itemId: `${prefix}${k}`, text: `t${k}` }));

/** A random valid question (ids are distinct per question, prefixes keep them apart between questions). */
export const questionArb = (qid: string): fc.Arbitrary<Question> => {
  const base = { questionId: qid, questionText: `Otázka ${qid}`, points: 1 };
  return fc.oneof(
    fc.integer({ min: 2, max: 6 }).chain((n) => {
      const options = items(`${qid}s`, n);
      return fc
        .constantFrom(...options)
        .map((o): Question => ({ ...base, type: 'SINGLE_CHOICE', options, key: { correctItemId: o.itemId } }));
    }),
    fc.integer({ min: 2, max: 6 }).chain((n) => {
      const options = items(`${qid}m`, n);
      return fc
        .subarray(
          options.map((o) => o.itemId),
          { minLength: 1 },
        )
        .map((ids): Question => ({ ...base, type: 'MULTIPLE_CHOICE', options, key: { correctItemIds: ids } }));
    }),
    fc.integer({ min: 2, max: 7 }).chain((n) => {
      const list = items(`${qid}o`, n);
      return fc
        .shuffledSubarray(
          list.map((o) => o.itemId),
          { minLength: n, maxLength: n },
        )
        .map((order): Question => ({ ...base, type: 'ORDERING', items: list, key: { correctOrder: order } }));
    }),
    fc.integer({ min: 2, max: 5 }).chain((n) =>
      fc.integer({ min: n, max: 6 }).chain((m) => {
        const leftItems = items(`${qid}l`, n);
        const rightItems = items(`${qid}r`, m);
        return fc
          .shuffledSubarray(
            rightItems.map((r) => r.itemId),
            { minLength: n, maxLength: n },
          )
          .map((rights): Question => ({
            ...base,
            type: 'MATCHING',
            leftItems,
            rightItems,
            key: { correctMatches: Object.fromEntries(leftItems.map((l, k) => [l.itemId, rights[k]!])) },
          }));
      }),
    ),
    fc
      .record({
        acceptableAnswers: fc.uniqueArray(word, { minLength: 1, maxLength: 3, selector: (w) => w.toLowerCase() }),
        exactMatch: fc.boolean(),
      })
      .map((key): Question => ({ ...base, type: 'OPEN_TEXT', key })),
    fc
      .uniqueArray(hex, { minLength: 1, maxLength: 6 })
      .chain((colors) =>
        fc
          .constantFrom(...colors)
          .map((c): Question => ({
            ...base,
            type: 'TEXTURE_CLICK',
            modelId: `m-${qid}`,
            textureId: 'tex',
            key: { areaId: areaIdOf(c) },
          }))
          .map((q) => ({ q, colors })),
      )
      .map(({ q, colors }) => Object.assign(q, { __colors: colors }) as Question),
  );
};

/** A random valid quiz plus the model refs its texture questions need. */
export const quizArb: fc.Arbitrary<{ quiz: Quiz; models: Map<string, ModelRef> }> = fc
  .integer({ min: 1, max: 6 })
  .chain((n) => fc.tuple(...Array.from({ length: n }, (_, k) => questionArb(`q${k}`))))
  .chain((qs) =>
    fc.tuple(
      fc.constant(qs),
      fc.array(fc.integer({ min: 1, max: 100 }), { minLength: qs.length, maxLength: qs.length }),
    ),
  )
  .map(([qs, points]) => {
    const models = new Map<string, ModelRef>();
    const questions = qs.map((q, k): Question => {
      const colors = (q as unknown as { __colors?: string[] }).__colors;
      const clean = { ...q, points: points[k]! } as Question & { __colors?: string[] };
      delete clean.__colors;
      if (clean.type === 'TEXTURE_CLICK' && colors)
        models.set(clean.modelId, {
          fileId: 'f',
          version: 1,
          textures: [{ textureId: 'tex', textureFileId: 'tf', isPrimary: true }],
          areas: { tex: areasOf(colors) },
        });
      return clean;
    });
    return {
      quiz: { ...sampleQuiz, questions },
      models,
    };
  });

export function snap(quiz: Quiz = sampleQuiz, models: ReadonlyMap<string, ModelRef> = sampleModels): AttemptSnapshot {
  const r = snapshotForAttempt(quiz, models);
  if (!r.ok) throw new Error(JSON.stringify(r.findings));
  return r.snapshot;
}
