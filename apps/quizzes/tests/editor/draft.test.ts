import { describe, expect, it } from 'vitest';
import type { QuestionWithKey, QuizWithAnswers } from '@mish/api-client/quizzes';
import {
  createQuestion,
  duplicate,
  emptyDraft,
  fromQuiz,
  move,
  sameQuiz,
  toInput,
  totalPoints,
  type DraftQuestion,
} from '../../src/editor/draft';

const stored = (questions: QuestionWithKey[]): QuizWithAnswers =>
  ({
    id: 'q1',
    name: 'Kosti',
    description: 'Popis',
    chapterId: 'c1',
    timeLimit: 20,
    maxAttempts: null,
    showCorrectAnswers: false,
    state: 'draft',
    version: 3,
    questionCount: questions.length,
    maxScore: 0,
    hasTextureQuestion: false,
    issues: [],
    questions,
  }) as unknown as QuizWithAnswers;

const base = (n: number) => ({ questionId: `q${n}`, questionText: `Otázka ${n}`, points: 2 });
const item = (id: string, text: string) => ({ itemId: id, text });

const all: QuestionWithKey[] = [
  {
    ...base(1),
    type: 'SINGLE_CHOICE',
    options: [item('a', 'A'), item('b', 'B')],
    key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
  },
  {
    ...base(2),
    type: 'MULTIPLE_CHOICE',
    options: [item('a', 'A'), item('b', 'B'), item('c', 'C')],
    key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['c', 'a'] },
  },
  {
    ...base(3),
    type: 'OPEN_TEXT',
    placeholder: 'např.',
    key: { type: 'OPEN_TEXT', acceptableAnswers: ['linea aspera', 'drsná čára'], exactMatch: true },
  },
  {
    ...base(4),
    type: 'MATCHING',
    leftItems: [item('l1', 'L1'), item('l2', 'L2')],
    // The right column in the author's order is r2, r1, r3: the editor shows pairs by the key, not by position.
    rightItems: [item('r2', 'R2'), item('r1', 'R1'), item('r3', 'Navíc')],
    key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2' } },
  },
  {
    ...base(5),
    type: 'ORDERING',
    items: [item('x', 'první'), item('y', 'druhé'), item('z', 'třetí')],
    key: { type: 'ORDERING', correctOrder: ['y', 'z', 'x'] },
  },
  {
    ...base(6),
    type: 'TEXTURE_CLICK',
    modelId: 'm1',
    textureId: 't1',
    key: { type: 'TEXTURE_CLICK', areaId: 'a-red' },
  },
];

describe('draft: the stored quiz and the body to send', () => {
  it('every type survives stored → form → body with its ids and key (R41, QZ-037)', () => {
    const draft = fromQuiz(stored(all));
    const body = toInput(draft);
    const q = body.questions;
    expect(q[0]).toMatchObject({ key: { correctItemId: 'b' }, options: [item('a', 'A'), item('b', 'B')] });
    // Multiple choice: the key lists the ids in the options' order, whatever order the key came in.
    expect(q[1]).toMatchObject({ key: { correctItemIds: ['a', 'c'] } });
    expect(q[2]).toMatchObject({
      placeholder: 'např.',
      key: { acceptableAnswers: ['linea aspera', 'drsná čára'], exactMatch: true },
    });
    expect(q[4]).toMatchObject({
      items: [item('y', 'druhé'), item('z', 'třetí'), item('x', 'první')],
      key: { correctOrder: ['y', 'z', 'x'] },
    });
    expect(q[5]).toMatchObject({ modelId: 'm1', textureId: 't1', key: { areaId: 'a-red' } });
  });

  it('a matching question is edited as rows of pairs; extra right items stay (R41)', () => {
    const draft = fromQuiz(stored(all));
    const matching = draft.questions[3]! as Extract<DraftQuestion, { type: 'MATCHING' }>;
    expect(matching.pairs.map((p) => [p.left.text, p.right.text])).toEqual([
      ['L1', 'R1'],
      ['L2', 'R2'],
    ]);
    expect(matching.extraRight.map((r) => r.text)).toEqual(['Navíc']);
    const body = toInput(draft).questions[3]! as {
      rightItems: { itemId: string }[];
      key: { correctMatches: Record<string, string> };
    };
    expect(body.key.correctMatches).toEqual({ l1: 'r1', l2: 'r2' });
    expect(body.rightItems.map((r) => r.itemId)).toEqual(['r1', 'r2', 'r3']);
  });

  it('QZ-092: requiring diacritics is off in a new question and survives stored → form → body when on', () => {
    const created = createQuestion('OPEN_TEXT');
    expect(created.type === 'OPEN_TEXT' && created.requireDiacritics).toBe(false);
    const on = { ...all[2]!, requireDiacritics: true } as (typeof all)[number];
    expect(toInput(fromQuiz(stored([on]))).questions[0]).toMatchObject({ requireDiacritics: true });
    expect(toInput(fromQuiz(stored(all))).questions[2]).not.toHaveProperty('requireDiacritics');
  });

  it('numbers are what is typed: a number that is not one reaches quiz-core as NaN, an empty attempts field is unlimited', () => {
    const draft = { ...fromQuiz(stored(all)), timeLimit: '1x', maxAttempts: '  ' };
    const body = toInput(draft);
    expect(Number.isNaN(body.timeLimit)).toBe(true);
    expect(body.maxAttempts).toBeNull();
    expect(toInput({ ...draft, maxAttempts: '3' }).maxAttempts).toBe(3);
  });

  it('R40: a new open question has exact match OFF and 1 point, a new quiz hides the answers (R47)', () => {
    const open = createQuestion('OPEN_TEXT');
    expect(open.type === 'OPEN_TEXT' && open.exactMatch).toBe(false);
    expect(open.points).toBe('1');
    expect(emptyDraft().showCorrectAnswers).toBe(false);
    expect(emptyDraft().maxAttempts).toBe('');
  });

  it('every new question has two empty items where the type has items, and none of its ids repeats', () => {
    const ids = (['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'MATCHING', 'ORDERING'] as const).flatMap((type) => {
      const q = createQuestion(type);
      if (q.type === 'MATCHING') return q.pairs.flatMap((p) => [p.left.id, p.right.id]);
      return 'options' in q ? q.options.map((o) => o.id) : 'items' in q ? q.items.map((o) => o.id) : [];
    });
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
  });

  it('duplicating gives new ids everywhere and the key points at the new items', () => {
    const [single, multiple, , matching, ordering] = fromQuiz(stored(all)).questions as [
      DraftQuestion,
      DraftQuestion,
      DraftQuestion,
      DraftQuestion,
      DraftQuestion,
    ];
    const copy = duplicate(single);
    expect(copy.uid).not.toBe(single.uid);
    if (copy.type !== 'SINGLE_CHOICE' || single.type !== 'SINGLE_CHOICE') throw new Error('type');
    expect(copy.options.map((o) => o.id)).not.toContain('a');
    expect(copy.options.find((o) => o.id === copy.correct)?.text).toBe('B');
    const m = duplicate(multiple);
    if (m.type !== 'MULTIPLE_CHOICE') throw new Error('type');
    expect(m.correct.map((id) => m.options.find((o) => o.id === id)?.text)).toEqual(['C', 'A']);
    const pair = duplicate(matching);
    const o = duplicate(ordering);
    expect(JSON.stringify(pair)).not.toContain('"l1"');
    expect(JSON.stringify(o)).not.toContain('"x"');
  });

  it('move keeps the list when nothing moves and clamps to the ends', () => {
    expect(move([1, 2, 3], 0, 0)).toEqual([1, 2, 3]);
    expect(move([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(move([1, 2, 3], 2, -4)).toEqual([3, 1, 2]);
    expect(move([1, 2, 3], 1, 99)).toEqual([1, 3, 2]);
  });

  it("QZ-032: the sum is quiz-core's: a question without valid points counts 0", () => {
    const draft = fromQuiz(stored(all));
    expect(totalPoints(draft)).toBe(12);
    expect(
      totalPoints({ ...draft, questions: draft.questions.map((q, i) => (i === 0 ? { ...q, points: 'x' } : q)) }),
    ).toBe(10);
  });
});

describe('sameQuiz (#583)', () => {
  const body = toInput(fromQuiz(stored(all)));
  it('ignores the ids of items, not the hint of an open question', () => {
    const renumbered = JSON.parse(JSON.stringify(body).replaceAll('"a"', '"z9"')) as typeof body;
    expect(sameQuiz(renumbered, body)).toBe(true);
    const hinted = { ...body, questions: body.questions.map((q) => ({ ...q, placeholder: 'jiná' })) };
    expect(sameQuiz(hinted, body)).toBe(false);
  });
});

describe('an unfinished draft (QZ-070)', () => {
  it('goes to the API with an empty key and comes back as the form left it', () => {
    const single = createQuestion('SINGLE_CHOICE');
    const [sent] = toInput({ ...emptyDraft(), questions: [single] }).questions;
    expect(sent).toMatchObject({ key: { type: 'SINGLE_CHOICE', correctItemId: '' } });
    const [first, open] = fromQuiz(
      stored([
        {
          ...base(1),
          type: 'SINGLE_CHOICE',
          options: [item('a', ''), item('b', '')],
          key: { type: 'SINGLE_CHOICE', correctItemId: '' },
        },
        { ...base(2), type: 'OPEN_TEXT', key: { type: 'OPEN_TEXT', acceptableAnswers: [], exactMatch: false } },
      ]),
    ).questions;
    expect(first).toMatchObject({ correct: null });
    // A row to type into, as a new question has.
    expect(open).toMatchObject({ answers: [{ text: '' }] });
  });
});

describe('a stored matching draft without a pair (QZ-070)', () => {
  it('keeps every item over reopening and saving', () => {
    const question: QuestionWithKey = {
      ...base(1),
      type: 'MATCHING',
      leftItems: [],
      rightItems: [item('r1', 'R1'), item('r2', 'R2')],
      key: { type: 'MATCHING', correctMatches: {} },
    };
    const [sent] = toInput(fromQuiz(stored([question]))).questions;
    expect(sent).toMatchObject({ leftItems: [], rightItems: [{ itemId: 'r1' }, { itemId: 'r2' }] });
  });
});
