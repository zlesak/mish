import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { areaIdOf, areasOf, quizArb, sampleModels, sampleQuiz, snap } from '../fixtures.js';
import type { Item, Question, Quiz } from '../../src/types/index.js';
import {
  checkAnswer,
  createAttemptPlan,
  letterName,
  seededRng,
  shuffle,
  snapshotForAttempt,
  toStudentQuestions,
  type ModelRef,
  type StudentQuestion,
} from '../../src/attempt/index.js';

const orderingQuiz = (n: number): Quiz => {
  const items: Item[] = Array.from({ length: n }, (_, k) => ({ itemId: `o${k}`, text: `t${k}` }));
  // QZ-017: the editor's author order is the correct order – the worst case for leaking.
  const q: Question = {
    questionId: 'q',
    type: 'ORDERING',
    questionText: 'x',
    points: 1,
    items,
    key: { correctOrder: items.map((i) => i.itemId) },
  };
  return { ...sampleQuiz, questions: [q] };
};
const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));

describe('shuffling and letters (R41, R50, S2)', () => {
  it.each([3, 4, 5])(
    'R41: for n = %i and 1 000 seeds the order equals the key at most 1/n! + 0.02 of the time',
    (n) => {
      const s = snap(orderingQuiz(n));
      const key = (s.questions[0] as Extract<Question, { type: 'ORDERING' }>).key.correctOrder.join();
      let same = 0;
      for (let seed = 0; seed < 1000; seed++) {
        const plan = createAttemptPlan(s, seededRng(`seed-${seed}`));
        if (plan.questions[0]!.order!.join() === key) same++;
      }
      expect(same / 1000).toBeLessThanOrEqual(1 / factorial(n) + 0.02);
    },
  );

  it('R41: the matching right column is shuffled too (pairs in author order would give the key away)', () => {
    let same = 0;
    for (let seed = 0; seed < 1000; seed++) {
      const st = toStudentQuestions(snap(), createAttemptPlan(snap(), seededRng(`m-${seed}`)));
      const m = st[2] as Extract<(typeof st)[number], { type: 'MATCHING' }>;
      if (m.rightItems.map((i) => i.itemId).join() === 'r2,r3,r1') same++;
    }
    expect(same / 1000).toBeLessThanOrEqual(1 / 6 + 0.02);
  });

  it('R41: the same seed gives the same plan; options of choice questions keep the author order', () => {
    const a = createAttemptPlan(snap(), seededRng('x'));
    const b = createAttemptPlan(snap(), seededRng('x'));
    expect(a).toEqual(b);
    const st = toStudentQuestions(snap(), a);
    expect((st[0] as unknown as { options: Item[] }).options.map((o) => o.itemId)).toEqual(['s1', 's2', 's3']);
    expect((st[1] as unknown as { options: Item[] }).options.map((o) => o.itemId)).toEqual(['m1', 'm2', 'm3']);
  });

  it('R50: letters are A, B, … without repetition, each area exactly once, randomly assigned', () => {
    const colors = new Set<string>();
    fc.assert(
      fc.property(fc.string(), (seed) => {
        const plan = createAttemptPlan(snap(), seededRng(seed));
        const letters = plan.questions[5]!.letters!;
        expect(letters.map((l) => l.letter)).toEqual(['A', 'B', 'C', 'D']);
        expect([...letters.map((l) => l.color)].sort()).toEqual(['#112233', '#445566', '#778899', '#aabbcc']);
        colors.add(letters[0]!.color);
      }),
      { numRuns: 300 },
    );
    expect(colors.size).toBe(4);
  });

  it('R50: letters continue AA, AB, … after Z', () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(letterName)).toEqual(['A', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });

  it('R41: Fisher–Yates is a permutation and never indexes outside, even with a broken generator', () => {
    fc.assert(
      fc.property(fc.array(fc.integer()), fc.constantFrom(0, 0.999999, 1, -1, Number.NaN), (list, r) => {
        expect([...shuffle(list, () => r)].sort()).toEqual([...list].sort());
      }),
    );
  });
});

describe('the student shape (R41, S1, S3)', () => {
  /** Puts canaries into every key text and returns the snapshot. */
  const canaried = (quiz: Quiz): Quiz => ({
    ...quiz,
    questions: quiz.questions.map((q, k) =>
      q.type === 'OPEN_TEXT' ? { ...q, key: { acceptableAnswers: [`KANAREK-${k}`], exactMatch: q.key.exactMatch } } : q,
    ),
  });

  it('S1: no key field and no key text in the attempt, for random quizzes and seeds (TS-03)', () => {
    fc.assert(
      fc.property(quizArb, fc.string(), ({ quiz, models }, seed) => {
        const s = snap(canaried(quiz), models);
        const json = JSON.stringify(toStudentQuestions(s, createAttemptPlan(s, seededRng(seed))));
        // R50 (ASM-068): no area id or area name either – `letters` carry only `letter` and `color`
        expect(json).not.toMatch(/KANAREK|"key"|correct|acceptableAnswers|exactMatch|areaColor|areaId|"areas"|area-/);
      }),
      { numRuns: 300 },
    );
  });

  it('S2: the student shape does not depend on the key at all (same seed, different keys → same output)', () => {
    const otherKey = (q: Question): Question => {
      switch (q.type) {
        case 'SINGLE_CHOICE':
          return { ...q, key: { correctItemId: q.options.at(-1)!.itemId } };
        case 'MULTIPLE_CHOICE':
          return { ...q, key: { correctItemIds: q.options.map((o) => o.itemId) } };
        case 'ORDERING':
          return { ...q, key: { correctOrder: [...q.key.correctOrder].reverse() } };
        case 'MATCHING': {
          const r = Object.values(q.key.correctMatches).reverse();
          return {
            ...q,
            key: { correctMatches: Object.fromEntries(Object.keys(q.key.correctMatches).map((l, i) => [l, r[i]!])) },
          };
        }
        case 'OPEN_TEXT':
          return { ...q, key: { acceptableAnswers: ['jiná'], exactMatch: !q.key.exactMatch } };
        case 'TEXTURE_CLICK':
          return q;
      }
    };
    fc.assert(
      fc.property(quizArb, fc.string(), ({ quiz, models }, seed) => {
        const a = snap(quiz, models);
        const b = snap({ ...quiz, questions: quiz.questions.map(otherKey) }, models);
        const pa = createAttemptPlan(a, seededRng(seed));
        expect(createAttemptPlan(b, seededRng(seed))).toEqual(pa);
        expect(toStudentQuestions(b, pa)).toEqual(toStudentQuestions(a, pa));
      }),
      { numRuns: 300 },
    );
  });

  it('S2: the texture key changes nothing for the student (its colour is one of the lettered areas)', () => {
    const other = {
      ...sampleQuiz,
      questions: sampleQuiz.questions.map((q) =>
        q.type === 'TEXTURE_CLICK' ? { ...q, key: { areaId: areaIdOf('#445566') } } : q,
      ),
    };
    const plan = createAttemptPlan(snap(), seededRng('t'));
    expect(toStudentQuestions(snap(other), plan)).toEqual(toStudentQuestions(snap(), plan));
  });

  it('S3: extra fields of a stored question or model ref (names, CSV) never reach the student', () => {
    const models = new Map([
      [
        'model-1',
        {
          ...sampleModels.get('model-1')!,
          csvContent: '#aabbcc,KANAREK-CSV',
          name: 'KANAREK-NAME',
          textures: [{ textureId: 'tex-1', textureFileId: 'tf-1', isPrimary: true, name: 'KANAREK-TEX' }],
        } as unknown as ModelRef,
      ],
    ]);
    const quiz = {
      ...sampleQuiz,
      questions: sampleQuiz.questions.map((q) => ({
        ...q,
        secret: 'KANAREK-Q',
        options: undefined,
        ...('options' in q ? { options: q.options.map((o) => ({ ...o, hint: 'KANAREK-O' })) } : {}),
      })),
    } as unknown as Quiz;
    const s = snap(quiz, models);
    const json = JSON.stringify([s, toStudentQuestions(s, createAttemptPlan(s, seededRng('s')))]);
    expect(json).not.toMatch(/KANAREK-(CSV|NAME|TEX|Q|O)/);
  });

  it('R50 (ASM-068): each letter carries exactly `letter` and `color` – no area id, no name – while the plan keeps the id', () => {
    const s = snap();
    const plan = createAttemptPlan(s, seededRng('r50'));
    const q = toStudentQuestions(s, plan)[5] as Extract<StudentQuestion, { type: 'TEXTURE_CLICK' }>;
    expect(q.letters.length).toBe(4);
    for (const l of q.letters) expect(Object.keys(l).sort()).toEqual(['color', 'letter']);
    expect(plan.questions[5]!.letters!.every((l) => l.areaId === areaIdOf(l.color))).toBe(true);
  });

  it('R43: the texture question carries the model files and version, and letters, but no area colour key', () => {
    const st = toStudentQuestions(snap(), createAttemptPlan(snap(), seededRng('m')));
    expect(st[5]).toEqual({
      questionId: 'q6',
      number: 6,
      type: 'TEXTURE_CLICK',
      questionText: 'Klikni',
      points: 7,
      model: {
        modelId: 'model-1',
        textureId: 'tex-1',
        fileId: 'file-1',
        version: 3,
        textures: [{ textureId: 'tex-1', textureFileId: 'tf-1', isPrimary: true }],
      },
      letters: expect.any(Array),
    });
    expect(st[4]).toEqual({ questionId: 'q5', number: 5, type: 'OPEN_TEXT', questionText: 'Napiš', points: 6 });
  });

  it('S2: a broken stored plan falls back to an order that does not follow the author or the key', () => {
    const s = snap();
    const st = toStudentQuestions(s, { questions: [{ questionId: 'q4', order: ['o1', 'o1', 'o2'] }] });
    expect((st[3] as unknown as { items: Item[] }).items.map((i) => i.itemId)).toEqual(['o1', 'o2', 'o3']); // sorted ids
    expect((st[5] as unknown as { letters: { color: string }[] }).letters.map((l) => l.color)).toEqual([
      '#112233',
      '#445566',
      '#778899',
      '#aabbcc',
    ]);
    expect(toStudentQuestions(s, null as never)).toHaveLength(6);
  });
});

describe('snapshotForAttempt (R43 #42 minimum)', () => {
  it('R43: the snapshot freezes the key, the texture areas and the model version', () => {
    const s = snap();
    expect(s.maxScore).toBe(27);
    expect(s.questions[5]).toMatchObject({
      key: { areaId: 'area-aabbcc' },
      // MOD-033: the areas of THIS model version, names included (server only), so a result shows its own version
      areas: areasOf(['#112233', '#aabbcc', '#445566', '#778899']),
      model: { version: 3 },
    });
  });

  it('R43: a quiz whose area, texture or model is gone cannot start (QUIZ_NEEDS_REPAIR findings)', () => {
    const r = (areas: ModelRef['areas'] | null) =>
      snapshotForAttempt(sampleQuiz, new Map(areas ? [['model-1', { ...sampleModels.get('model-1')!, areas }]] : []));
    expect(r({ 'tex-1': areasOf(['#000000']) })).toEqual({
      ok: false,
      findings: [{ pointer: '/questions/5/key/areaId', code: 'AREA_NOT_FOUND', params: { question: 6 } }],
    });
    // QZ-048: the key is the id – the same colour under another id is not the key's area
    expect(r({ 'tex-1': [{ areaId: 'other', color: '#aabbcc', name: 'x' }] })).toMatchObject({
      ok: false,
      findings: [{ code: 'AREA_NOT_FOUND' }],
    });
    expect(r({})).toMatchObject({ ok: false, findings: [{ code: 'TEXTURE_NOT_FOUND' }] });
    expect(r(null)).toMatchObject({ ok: false, findings: [{ code: 'MODEL_NOT_FOUND' }] });
  });

  it('R43: area colours are lower-cased and each colour (and id) is taken once, the first wins', () => {
    const s = snap(
      sampleQuiz,
      new Map([
        [
          'model-1',
          {
            ...sampleModels.get('model-1')!,
            areas: {
              'tex-1': [
                { areaId: 'area-aabbcc', color: '#AABBCC', name: 'První' },
                { areaId: 'dup', color: '#aabbcc', name: 'Druhá' },
                { areaId: 'area-aabbcc', color: '#000000', name: 'Třetí' },
              ],
            },
          },
        ],
      ]),
    );
    expect(s.questions[5]).toMatchObject({ areas: [{ areaId: 'area-aabbcc', color: '#aabbcc', name: 'První' }] });
  });

  it('S3: the snapshot copies only id, colour and name of an area', () => {
    const extra = { areaId: 'area-aabbcc', color: '#aabbcc', name: 'N', secret: 'x' };
    const s = snap(
      sampleQuiz,
      new Map([['model-1', { ...sampleModels.get('model-1')!, areas: { 'tex-1': [extra] } }]]),
    );
    expect(s.questions[5]).toMatchObject({ areas: [{ areaId: 'area-aabbcc', color: '#aabbcc', name: 'N' }] });
    expect(JSON.stringify(s)).not.toContain('secret');
  });
});

describe('checkAnswer (S7, R42)', () => {
  const s = snap();
  const plan = createAttemptPlan(s, seededRng('c'));
  const ok = (qid: string, a: unknown) => checkAnswer(s, plan, qid, a).ok;

  it('S7: an answer for a question outside the attempt is refused, not ignored', () => {
    expect(checkAnswer(s, plan, 'nope', { type: 'OPEN_TEXT', text: 'x' })).toEqual({
      ok: false,
      finding: { pointer: '/questionId', code: 'QUESTION_UNKNOWN' },
    });
  });

  it('ASM-037: the answer type must be the question type', () => {
    expect(checkAnswer(s, plan, 'q1', { type: 'OPEN_TEXT', text: 's2' })).toEqual({
      ok: false,
      finding: { pointer: '/type', code: 'ANSWER_INVALID' },
    });
  });

  it("S7: only the question's own item ids, none twice, within the count", () => {
    expect(ok('q1', { type: 'SINGLE_CHOICE', itemId: 's1' })).toBe(true);
    expect(ok('q1', { type: 'SINGLE_CHOICE', itemId: 'm1' })).toBe(false);
    expect(ok('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m1', 'm1'] })).toBe(false);
    expect(ok('q2', { type: 'MULTIPLE_CHOICE', itemIds: [] })).toBe(true);
    expect(ok('q4', { type: 'ORDERING', order: ['o1'] })).toBe(true);
    expect(ok('q4', { type: 'ORDERING', order: ['o1', 'o2', 'o3', 'o1'] })).toBe(false);
    expect(ok('q3', { type: 'MATCHING', matches: { l1: 'r1', l2: 'r1' } })).toBe(true);
    expect(ok('q3', { type: 'MATCHING', matches: { r1: 'l1' } })).toBe(false);
    expect(ok('q3', { type: 'MATCHING', matches: JSON.parse('{"__proto__":"r1"}') })).toBe(false);
  });

  it('R42: an open answer has at most 1000 code points', () => {
    expect(ok('q5', { type: 'OPEN_TEXT', text: 'x'.repeat(1000) })).toBe(true);
    expect(ok('q5', { type: 'OPEN_TEXT', text: 'x'.repeat(1001) })).toBe(false);
  });

  it("R50: the texture answer is one of the attempt's letters", () => {
    expect(ok('q6', { type: 'TEXTURE_CLICK', letter: 'D' })).toBe(true);
    expect(ok('q6', { type: 'TEXTURE_CLICK', letter: 'E' })).toBe(false);
    expect(ok('q6', { type: 'TEXTURE_CLICK', letter: '#aabbcc' })).toBe(false);
  });

  it('S7: the stored answer is a copy with known fields only', () => {
    const r = checkAnswer(s, plan, 'q5', { type: 'OPEN_TEXT', text: 'a', junk: 'x'.repeat(100) });
    expect(r).toEqual({ ok: true, answer: { type: 'OPEN_TEXT', text: 'a' } });
  });

  it('S7: never throws on any input (TS-03)', () => {
    fc.assert(
      fc.property(fc.constantFrom('q1', 'q2', 'q3', 'q4', 'q5', 'q6'), fc.anything(), (qid, a) => {
        expect(typeof checkAnswer(s, plan, qid, a).ok).toBe('boolean');
      }),
      { numRuns: 2000 },
    );
  });
});

describe('plan details (mutation-tested, R53)', () => {
  const s = snap();

  it('R41: the generator is pinned (a stored seed must mean the same plan after a deploy)', () => {
    const r = seededRng('abc');
    expect([r(), r(), r()]).toEqual([0.6712923350278288, 0.2084990395233035, 0.24032497499138117]);
    expect(seededRng('')()).toBe(0.7160958386957645);
  });

  it('R41: the generator is uniform enough (10 buckets of 20 000 draws within ±10 %)', () => {
    const r = seededRng('uniform');
    const buckets = Array(10).fill(0) as number[];
    for (let k = 0; k < 20_000; k++) buckets[Math.floor(r() * 10)]!++;
    for (const b of buckets) expect(Math.abs(b - 2000)).toBeLessThan(200);
  });

  it('R41: the plan lists every question; only ordering and matching carry an order, only textures letters', () => {
    const plan = createAttemptPlan(s, seededRng('p'));
    expect(plan.questions.map((q) => Object.keys(q).sort().join())).toEqual([
      'questionId',
      'questionId',
      'order,questionId',
      'order,questionId',
      'questionId',
      'letters,questionId',
    ]);
    expect([...plan.questions[2]!.order!].sort()).toEqual(['r1', 'r2', 'r3']);
    expect([...plan.questions[3]!.order!].sort()).toEqual(['o1', 'o2', 'o3']);
  });

  it("R41: the student sees exactly the plan's order (ordering items, matching right column), left column as authored", () => {
    const plan = createAttemptPlan(s, seededRng('exact'));
    const st = toStudentQuestions(s, plan) as unknown as Record<string, Item[]>[];
    expect(st[3]!['items']!.map((i) => i.itemId)).toEqual(plan.questions[3]!.order);
    expect(st[2]!['rightItems']!.map((i) => i.itemId)).toEqual(plan.questions[2]!.order);
    expect(st[2]!['leftItems']!.map((i) => i.itemId)).toEqual(['l1', 'l2', 'l3']);
    expect(st[3]!['items']!.find((i) => i.itemId === 'o1')).toEqual({ itemId: 'o1', text: 'kůže' });
  });

  it('R41: the matching right column takes many orders over seeds', () => {
    const seen = new Set<string>();
    for (let k = 0; k < 200; k++) seen.add(createAttemptPlan(s, seededRng(`v${k}`)).questions[2]!.order!.join());
    expect(seen.size).toBe(6);
  });

  it('S2: a stored order that is not a permutation of the items falls back to sorted ids', () => {
    const quiz = {
      ...sampleQuiz,
      questions: [
        {
          ...sampleQuiz.questions[3]!,
          items: [
            { itemId: 'z', text: 'z' },
            { itemId: 'a', text: 'a' },
            { itemId: 'm', text: 'm' },
          ],
          key: { correctOrder: ['z', 'a', 'm'] },
        },
      ],
    } as Quiz;
    const sn = snap(quiz);
    const ids = (order: unknown) =>
      (
        toStudentQuestions(sn, { questions: [{ questionId: 'q4', order } as never] })[0] as unknown as { items: Item[] }
      ).items.map((i) => i.itemId);
    expect(ids(['m', 'z', 'a'])).toEqual(['m', 'z', 'a']);
    for (const bad of [['m', 'z', 'x'], ['m', 'z'], ['m', 'z', 'a', 'a'], ['m', 'm', 'a'], 'mza', undefined])
      expect(ids(bad)).toEqual(['a', 'm', 'z']);
    expect(toStudentQuestions(sn, { questions: [null as never] })).toHaveLength(1);
  });

  it('R50: stored letters that do not cover the areas exactly once, as A, B, …, fall back to sorted colours', () => {
    const fallback = ['#112233', '#445566', '#778899', '#aabbcc'];
    const colorsOf = (letters: unknown) =>
      (
        toStudentQuestions(s, { questions: [{ questionId: 'q6', letters } as never] })[5] as unknown as {
          letters: { letter: string; color: string }[];
        }
      ).letters;
    const l = (letter: string, color: string, areaId = areaIdOf(color)) => ({ letter, color, areaId });
    const good = [l('A', '#aabbcc'), l('B', '#112233'), l('C', '#778899'), l('D', '#445566')];
    expect(colorsOf(good)).toEqual(good.map(({ letter, color }) => ({ letter, color })));
    const bads = [
      good.slice(0, 3),
      [...good.slice(0, 3), l('D', '#aabbcc')],
      [...good.slice(0, 3), l('C', '#445566')],
      [...good.slice(0, 3), l('E', '#445566')],
      [...good.slice(0, 3), l('D', '#000000')],
      // the id of one area with the colour of another: the plan does not match the snapshot
      [...good.slice(0, 3), l('D', '#445566', 'area-aabbcc')],
      [...good.slice(0, 3), l('D', '#445566', 'unknown')],
      [...good.slice(0, 3), null],
    ];
    for (const bad of bads) expect(colorsOf(bad).map((l) => l.color)).toEqual(fallback);
    expect(colorsOf(bads[0]).map((l) => l.letter)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('S7: answer findings point at the offending field', () => {
    const plan = createAttemptPlan(s, seededRng('c'));
    const ptr = (qid: string, a: unknown) => {
      const r = checkAnswer(s, plan, qid, a);
      return r.ok ? null : r.finding.pointer;
    };
    expect(ptr('q1', { type: 'SINGLE_CHOICE', itemId: 'x' })).toBe('/itemId');
    expect(ptr('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['m9'] })).toBe('/itemIds');
    expect(ptr('q2', { type: 'MULTIPLE_CHOICE', itemIds: {} })).toBe('/itemIds');
    expect(ptr('q2', { type: 'MULTIPLE_CHOICE', itemIds: [1] })).toBe('/itemIds');
    expect(ptr('q2', { type: 'MULTIPLE_CHOICE', itemIds: { length: 1, 0: 'm1' } })).toBe('/itemIds');
    expect(ptr('q4', { type: 'ORDERING', order: ['o9'] })).toBe('/order');
    expect(ptr('q3', { type: 'MATCHING', matches: ['r1'] })).toBe('/matches');
    expect(ptr('q3', { type: 'MATCHING', matches: 'l1' })).toBe('/matches');
    expect(ptr('q3', { type: 'MATCHING', matches: { l1: 'r1', l2: 'r2', l3: 'r3', l4: 'r1' } })).toBe('/matches');
    expect(ptr('q3', { type: 'MATCHING', matches: { l1: 5 } })).toBe('/matches');
    expect(ptr('q5', { type: 'OPEN_TEXT', text: 5 })).toBe('/text');
    expect(ptr('q6', { type: 'TEXTURE_CLICK', letter: 'Z' })).toBe('/letter');
  });

  it('R43: repair findings point at the missing model or texture', () => {
    expect(snapshotForAttempt(sampleQuiz, new Map())).toEqual({
      ok: false,
      findings: [{ pointer: '/questions/5/modelId', code: 'MODEL_NOT_FOUND', params: { question: 6 } }],
    });
    expect(
      snapshotForAttempt(sampleQuiz, new Map([['model-1', { ...sampleModels.get('model-1')!, areas: {} }]])),
    ).toEqual({
      ok: false,
      findings: [{ pointer: '/questions/5/textureId', code: 'TEXTURE_NOT_FOUND', params: { question: 6 } }],
    });
  });
});
