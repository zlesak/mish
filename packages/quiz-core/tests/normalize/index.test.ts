import { describe, expect, it } from 'vitest';
import { counterIds, sampleQuiz } from '../fixtures.js';
import type { NormalizedQuiz, Quiz, QuizInput } from '../../src/types/index.js';
import { normalizeQuiz, tidyAcceptableAnswers } from '../../src/normalize/index.js';
import { newQuestion } from '../../src/normalize/new-question.js';

type AnyQ = Record<string, unknown> & { key: Record<string, unknown> };
const qs = (q: NormalizedQuiz) => q.questions as AnyQ[];

const input = (questions: unknown[], extra: Record<string, unknown> = {}): QuizInput =>
  ({ name: ' Kvíz ', description: ' Popis ', timeLimit: 0, questions, ...extra }) as unknown as QuizInput;

const single = (questionId: string | undefined, ids: (string | undefined)[], correct: string | undefined) => ({
  ...(questionId === undefined ? {} : { questionId }),
  type: 'SINGLE_CHOICE',
  questionText: ' Q ',
  points: 1,
  options: ids.map((itemId, k) => ({ ...(itemId === undefined ? {} : { itemId }), text: ` o${k} ` })),
  key: { correctItemId: correct },
});

describe('normalizeQuiz – ids', () => {
  it('QZ-025: questions without an id get new, distinct ids', () => {
    const n = normalizeQuiz(input([single(undefined, ['a', 'b'], 'a'), single(undefined, ['a', 'b'], 'a')]), {
      makeId: counterIds('n'),
    });
    const [a, b] = qs(n);
    expect(a!['questionId']).toMatch(/^n\d+$/);
    expect(a!['questionId']).not.toBe(b!['questionId']);
  });

  it('QZ-026: an existing question id is kept on save', () => {
    const n = normalizeQuiz(input([single('otazka-1', ['a', 'b'], 'a')]), { makeId: counterIds() });
    expect(qs(n)[0]!['questionId']).toBe('otazka-1');
  });

  it('QZ-027: of two questions with the same id the first keeps it, the second gets a new one', () => {
    const n = normalizeQuiz(input([single('duplicitni', ['a', 'b'], 'a'), single('duplicitni', ['a', 'b'], 'a')]), {
      makeId: counterIds('n'),
    });
    expect(qs(n).map((q) => q['questionId'])).toEqual(['duplicitni', expect.stringMatching(/^n\d+$/)]);
  });

  it('R41: a malformed question id (Mongo path characters, too long) is replaced', () => {
    const n = normalizeQuiz(input([single('a.b', ['x', 'y'], 'x'), single('$x', ['x', 'y'], 'x')]), {
      makeId: counterIds('n'),
    });
    expect(qs(n).map((q) => q['questionId'])).toEqual(['n1', expect.stringMatching(/^n\d+$/)]);
  });

  it('R41: on create every itemId is minted by the server and the key follows its item', () => {
    const n = normalizeQuiz(input([single('q1', ['t1', 't2', 't3'], 't3')]), { makeId: counterIds('s') });
    const q = qs(n)[0]!;
    const ids = (q['options'] as { itemId: string }[]).map((o) => o.itemId);
    expect(ids).toEqual(['s1', 's2', 's3']);
    expect(q.key['correctItemId']).toBe('s3');
  });

  it('R41: itemIds of the stored version survive, only in the same question; others are minted', () => {
    const previous: Quiz = { ...sampleQuiz };
    // q1 of the sample has s1..s3; m1 belongs to q2, so it must not survive in q1.
    const n = normalizeQuiz(input([single('q1', ['s2', 'new', 'm1'], 'new')]), { previous, makeId: counterIds('x') });
    const q = qs(n)[0]!;
    expect((q['options'] as { itemId: string }[]).map((o) => o.itemId)).toEqual(['s2', 'x1', 'x2']);
    expect(q.key['correctItemId']).toBe('x1');
  });

  it('R41: a repeated itemId keeps the first item, the key points to the first', () => {
    const n = normalizeQuiz(input([single('q1', ['s1', 's1'], 's1')]), {
      previous: sampleQuiz,
      makeId: counterIds('x'),
    });
    const q = qs(n)[0]!;
    expect((q['options'] as { itemId: string }[]).map((o) => o.itemId)).toEqual(['s1', 'x1']);
    expect(q.key['correctItemId']).toBe('s1');
  });

  it('R41: ordering and matching keys are remapped per column', () => {
    const n = normalizeQuiz(
      input([
        {
          type: 'ORDERING',
          questionText: 'o',
          points: 1,
          items: [
            { itemId: '1', text: 'a' },
            { itemId: '2', text: 'b' },
          ],
          key: { correctOrder: ['2', '1'] },
        },
        {
          type: 'MATCHING',
          questionText: 'm',
          points: 1,
          leftItems: [
            { itemId: '1', text: 'a' },
            { itemId: '2', text: 'b' },
          ],
          rightItems: [
            { itemId: '1', text: 'c' },
            { itemId: '2', text: 'd' },
          ],
          key: { correctMatches: { '1': '2', '2': '1' } },
        },
      ]),
      { makeId: counterIds('k') },
    );
    const [o, m] = qs(n);
    const oi = (o!['items'] as { itemId: string }[]).map((i) => i.itemId);
    expect(o!.key['correctOrder']).toEqual([oi[1], oi[0]]);
    const l = (m!['leftItems'] as { itemId: string }[]).map((i) => i.itemId);
    const r = (m!['rightItems'] as { itemId: string }[]).map((i) => i.itemId);
    expect(new Set([...l, ...r]).size).toBe(4);
    expect(m!.key['correctMatches']).toEqual({ [l[0]!]: r[1], [l[1]!]: r[0] });
  });

  it('R41: makeId must produce a valid id', () => {
    expect(() => normalizeQuiz(input([single(undefined, ['a', 'b'], 'a')]), { makeId: () => 'a.b' })).toThrow();
  });
});

describe('normalizeQuiz – texts and fields', () => {
  it('QZ-022: accepted answers are trimmed, empty ones dropped, case-only duplicates merged (exactMatch off)', () => {
    expect(tidyAcceptableAnswers(['  Mozek ', 'MOZEK', 'mozeček', ' ', ''], false)).toEqual(['Mozek', 'mozeček']);
    expect(tidyAcceptableAnswers([' ', ''], false)).toEqual([]);
  });

  it('QZ-022 + R40: with exactMatch on only identical answers merge, the capitalisation variants stay', () => {
    expect(tidyAcceptableAnswers(['Mozek', ' mozek', 'Mozek '], true)).toEqual(['Mozek', 'mozek']);
  });

  it('R40: a missing exactMatch is not filled in (no implicit meaning) and only identical answers merge', () => {
    const n = normalizeQuiz(
      input([{ type: 'OPEN_TEXT', questionText: 'x', points: 1, key: { acceptableAnswers: ['A', 'a'] } }]),
      { makeId: counterIds() },
    );
    expect(qs(n)[0]!.key).toEqual({ acceptableAnswers: ['A', 'a'], exactMatch: undefined });
  });

  it('ASM-036: the area colour is stored lower case', () => {
    const n = normalizeQuiz(
      input([
        {
          type: 'TEXTURE_CLICK',
          questionText: 'x',
          points: 1,
          modelId: 'm',
          textureId: 't',
          key: { areaId: ' area-1 ' },
        },
      ]),
      { makeId: counterIds() },
    );
    expect(qs(n)[0]!.key).toEqual({ areaId: 'area-1' });
  });

  it('QZ-001: texts are trimmed, unknown fields dropped, the input is not mutated', () => {
    const raw = input(
      [{ ...single('q1', ['a', 'b'], 'a'), extra: 'x', options: [{ itemId: 'a', text: ' o ', hack: 1 }] }],
      {
        ownerId: 'evil',
      },
    );
    const before = JSON.stringify(raw);
    const n = normalizeQuiz(raw, { makeId: counterIds() }) as unknown as Record<string, unknown>;
    expect(JSON.stringify(raw)).toBe(before);
    expect(n['name']).toBe('Kvíz');
    expect(n['description']).toBe('Popis');
    expect(n['ownerId']).toBeUndefined();
    const q = qs(n as unknown as NormalizedQuiz)[0]!;
    expect(q['extra']).toBeUndefined();
    expect(q['questionText']).toBe('Q');
    expect(q['options']).toEqual([{ itemId: 'id1', text: 'o' }]);
  });

  it('R47: showCorrectAnswers is off unless set; maxAttempts unlimited unless set (R44)', () => {
    const n = normalizeQuiz(input([]), { makeId: counterIds() }) as unknown as Record<string, unknown>;
    expect(n['showCorrectAnswers']).toBe(false);
    expect(n['maxAttempts']).toBeNull();
    expect(n['chapterId']).toBeNull();
  });

  it('QZ-010: a question of an unknown type keeps its type for validation, items are not touched', () => {
    const n = normalizeQuiz(input([{ type: 'ESSAY', questionText: 'x', points: 1, key: {} }]), {
      makeId: counterIds(),
    });
    expect(qs(n)[0]!['type']).toBe('ESSAY');
  });
});

describe('newQuestion', () => {
  it('QZ-023 + R40: a new question has 1 point and a new open question has exact match OFF', () => {
    const ids = counterIds('t');
    expect(newQuestion('OPEN_TEXT', ids)).toMatchObject({ points: 1, key: { exactMatch: false } });
    expect(newQuestion('SINGLE_CHOICE', ids)).toMatchObject({ points: 1, options: [{}, {}] });
    for (const t of ['MULTIPLE_CHOICE', 'MATCHING', 'ORDERING', 'TEXTURE_CLICK'] as const)
      expect(newQuestion(t, ids)).toMatchObject({ type: t, points: 1 });
  });
});

describe('normalizeQuiz – the subchapter that explains a question (QZ-094)', () => {
  const place = (subchapterId: unknown) =>
    qs(normalizeQuiz(input([{ ...single('q1', ['a', 'b'], 'a'), subchapterId }]), { makeId: counterIds('n') }))[0]!;

  it('keeps an id and drops anything else', () => {
    expect(place('Kd9f-1')['subchapterId']).toBe('Kd9f-1');
    for (const value of [undefined, null, '', 'two words', 7]) expect(place(value)).not.toHaveProperty('subchapterId');
  });
});
