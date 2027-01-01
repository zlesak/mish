// The overview after a question was changed (#1059, ASM-080): answers are counted only with the wording the student
// saw. The results are graded by quiz-core from a snapshot, as a submission does; Mongo and the quizzes module are
// stand-ins.
import { describe, expect, it } from 'vitest';
import { createAttemptPlan, snapshotForAttempt, type ModelRef } from '@mish/quiz-core/attempt';
import { grade } from '@mish/quiz-core/grading';
import type { Question, Quiz } from '@mish/quiz-core';
import { ResultsService } from '../../../src/modules/assessment/results.service';
import { wordingOfQuestion, wordingOfResult } from '../../../src/modules/assessment/wording';

const items = (...texts: string[]) => texts.map((text, i) => ({ itemId: `o${i + 1}`, text }));
const single = {
  questionId: 'q1',
  type: 'SINGLE_CHOICE',
  questionText: 'Nejdelší kost?',
  points: 1,
  options: items('Stehenní', 'Holenní', 'Pažní'),
  key: { correctItemId: 'o1' },
} as const satisfies Question;
const other = {
  questionId: 'q2',
  type: 'OPEN_TEXT',
  questionText: 'Napiš',
  points: 1,
  key: { acceptableAnswers: ['Femur'], exactMatch: false },
} as const satisfies Question;

const quizOf = (...questions: Question[]): Quiz => ({
  name: 'Kosti',
  description: '',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: true,
  questions,
});

let n = 0;
/** A stored result of `student`, who answered the first question with `pick` over the quiz as it was then. */
function result(student: string, quiz: Quiz, pick: string) {
  n += 1;
  const snap = snapshotForAttempt(quiz, new Map());
  if (!snap.ok) throw new Error('snapshot');
  const graded = grade(snap.snapshot, { questions: [] }, [
    { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: pick } },
  ]);
  return {
    userId: student,
    name: quiz.name,
    percentage: graded.percentage,
    created: new Date(1_000_000 + n),
    attemptNumber: 1,
    completion: 'submitted',
    items: graded.items,
  };
}

async function overviewOf(current: Quiz | null, results: readonly ReturnType<typeof result>[]) {
  const mongo = { db: () => ({ collection: () => ({ find: () => results }) }) };
  const quizzes = { currentQuestions: async () => current?.questions ?? null };
  const service = new ResultsService(mongo as never, null as never, null as never, null as never, quizzes as never);
  return service.overview('quiz-1');
}
const of = (o: Awaited<ReturnType<typeof overviewOf>>, id: string) => o.questions.filter((q) => q.questionId === id);

const before = quizOf(single, other);
const changed = (over: Partial<typeof single> | Record<string, unknown>) =>
  quizOf({ ...single, ...over } as Question, other);

describe('overview after a question was changed (#1059, ASM-080)', () => {
  it.each([
    ['the wording', { questionText: 'Nejkratší kost?' }],
    ['an option', { options: items('Stehenní', 'Holenní', 'Loketní') }],
    ['the correct answer', { key: { correctItemId: 'o2' } }],
  ])('a change of %s keeps the old answers with the old wording, the current one first', async (_what, over) => {
    const o = await overviewOf(changed(over), [result('a', before, 'o1'), result('b', changed(over), 'o3')]);
    expect(of(o, 'q1')).toMatchObject([
      { earlierWording: false, resultCount: 1, correctShare: 0, firstCorrectShare: 0, analysedStudents: 1 },
      { earlierWording: true, resultCount: 1, correctShare: 1, firstCorrectShare: 1, analysedStudents: 1 },
    ]);
    const [now, then] = of(o, 'q1');
    expect(now!.wordingId).not.toBe(then!.wordingId);
    expect(then!.questionText).toBe('Nejdelší kost?');
    expect(then!.options).toEqual(single.options);
    // The untouched question stays one row over both attempts.
    expect(of(o, 'q2')).toMatchObject([{ earlierWording: false, resultCount: 2 }]);
    expect(of(o, 'q2')[0]).not.toHaveProperty('analysedStudents');
    expect(of(o, 'q2')[0]).not.toHaveProperty('options');
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['the text', { questionText: 'Nejkratší kost?' }, ['QUESTION_TEXT']],
    ['the options', { options: items('Stehenní', 'Holenní', 'Loketní') }, ['OPTIONS']],
    ['their order', { options: [...single.options].reverse() }, ['OPTIONS']],
    ['the right answer', { key: { correctItemId: 'o2' } }, ['CORRECT_ANSWER']],
    [
      'the text and the answer',
      { questionText: 'Jiná?', key: { correctItemId: 'o2' } },
      ['QUESTION_TEXT', 'CORRECT_ANSWER'],
    ],
  ])('an earlier wording says what differs from the current one: %s', async (_what, over, differs) => {
    const o = await overviewOf(changed(over), [result('a', before, 'o1')]);
    expect(of(o, 'q1')[0]!.changed).toEqual(differs);
  });

  it('without a quiz the newest wording is compared with; a current and a removed one say nothing', async () => {
    const after = changed({ key: { correctItemId: 'o2' } });
    const deleted = await overviewOf(null, [result('a', before, 'o1'), result('b', after, 'o1')]);
    expect(of(deleted, 'q1').map((q) => q.changed)).toEqual([undefined, ['CORRECT_ANSWER']]);
    const removed = await overviewOf(quizOf(other), [result('a', before, 'o1')]);
    expect(of(removed, 'q1')[0]).not.toHaveProperty('changed');
  });

  it('a row carries the number of the question in the quiz now, a removed one comes after the last', async () => {
    const added = { ...other, questionId: 'q9' };
    const o = await overviewOf(quizOf(added, other), [result('a', before, 'o1')]);
    // q9 has no answers yet: no row, but q2 is the quiz's second question all the same.
    expect(o.questions.map((q) => [q.questionId, q.number])).toEqual([
      ['q2', 2],
      ['q1', 3],
    ]);
  });

  it('a change nobody handed in yet leaves only the earlier wording, never the new text with the old answers', async () => {
    const o = await overviewOf(changed({ questionText: 'Nejkratší kost?' }), [result('a', before, 'o1')]);
    expect(of(o, 'q1')).toMatchObject([{ earlierWording: true, questionText: 'Nejdelší kost?', correctShare: 1 }]);
  });

  it('the order of the options of a choice is something the student saw: another order splits', async () => {
    const after = changed({ options: [...single.options].reverse() });
    const o = await overviewOf(after, [result('a', before, 'o1'), result('b', after, 'o1')]);
    expect(of(o, 'q1')).toMatchObject([
      { earlierWording: false, resultCount: 1 },
      { earlierWording: true, resultCount: 1 },
    ]);
  });

  it('the order of questions, the points and another writing of an accepted answer do not split', async () => {
    const after = quizOf(
      { ...other, key: { acceptableAnswers: ['femur', 'Femur'], exactMatch: false } },
      { ...single, points: 5 },
    );
    const o = await overviewOf(after, [result('a', before, 'o1'), result('b', after, 'o1')]);
    expect(o.questions.map((q) => [q.questionId, q.earlierWording, q.resultCount])).toEqual([
      ['q2', false, 2],
      ['q1', false, 2],
    ]);
  });

  it('a removed question is kept as an earlier wording, after the current ones', async () => {
    const o = await overviewOf(quizOf(other), [result('a', before, 'o1')]);
    expect(o.questions.map((q) => [q.questionId, q.earlierWording])).toEqual([
      ['q2', false],
      ['q1', true],
    ]);
  });

  it('for a deleted quiz the newest wording stands as the current one', async () => {
    const after = changed({ questionText: 'Nejkratší kost?' });
    const o = await overviewOf(null, [result('a', before, 'o1'), result('b', after, 'o1')]);
    expect(of(o, 'q1')).toMatchObject([
      { earlierWording: false, questionText: 'Nejkratší kost?' },
      { earlierWording: true, questionText: 'Nejdelší kost?' },
    ]);
  });

  it('a draft with an unfinished question does not break the overview', async () => {
    const unfinished = changed({ options: [], key: undefined });
    const o = await overviewOf(unfinished, [result('a', before, 'o1')]);
    expect(of(o, 'q1')).toMatchObject([{ earlierWording: true }]);
  });

  it('wrong answers of a wording are counted over the students who saw it; all students keep the thresholds', async () => {
    const after = changed({ questionText: 'Nejkratší kost?' });
    const old = ['a', 'b', 'c', 'd', 'e'].map((s) => result(s, before, 'o2'));
    const o = await overviewOf(after, [...old, result('f', after, 'o3')]);
    const [now, then] = of(o, 'q1');
    expect(then).toMatchObject({ analysedStudents: 5, wrongAnswers: [{ kind: 'item', itemId: 'o2', count: 5 }] });
    // One student of the new wording is below the 5 a detail needs, whatever the quiz has.
    expect(now).toMatchObject({ analysedStudents: 1, wrongAnswers: [] });
  });
});

// The wording of a stored result and that of the quiz's question now are built from two shapes; each pair has to agree
// when nothing changed and to differ, on both sides alike, when something the student saw or was graded by changed.
describe('wording of a question: the snapshot and the quiz now (ASM-080)', () => {
  const pairs = (n: number) => items(...Array.from({ length: n }, (_, i) => `T${i + 1}`));
  const hint = { ...other, placeholder: 'latinsky' } as const satisfies Question;
  const ordering = {
    questionId: 'q3',
    type: 'ORDERING',
    questionText: 'Seřaď',
    points: 1,
    items: pairs(4),
    key: { correctOrder: ['o2', 'o1', 'o4', 'o3'] },
  } as const satisfies Question;
  const matching = {
    questionId: 'q4',
    type: 'MATCHING',
    questionText: 'Přiřaď',
    points: 1,
    leftItems: pairs(3),
    rightItems: pairs(3),
    key: { correctMatches: { o1: 'o2', o2: 'o3', o3: 'o1' } },
  } as const satisfies Question;
  const texture = {
    questionId: 'q5',
    type: 'TEXTURE_CLICK',
    questionText: 'Klikni',
    points: 1,
    modelId: 'm1',
    textureId: 't1',
    key: { areaId: 'a1' },
  } as const satisfies Question;
  const areas = [
    { areaId: 'a1', color: '#ff0000', name: 'Lalok' },
    { areaId: 'a2', color: '#00ff00', name: 'Krk' },
  ];
  const models = new Map<string, ModelRef>([
    ['m1', { fileId: 'f1', version: 1, textures: [], areas: { t1: areas, t2: areas } }],
  ]);

  /** The wording of the result of an attempt that started over `q`, with a shuffled plan. */
  function seen(q: Question): string {
    const snap = snapshotForAttempt(quizOf(q), models);
    if (!snap.ok) throw new Error(JSON.stringify(snap.findings));
    let seed = 0.9;
    const plan = createAttemptPlan(snap.snapshot, () => (seed = (seed * 7.3) % 1));
    return wordingOfResult(grade(snap.snapshot, plan, []).items[0]!).id;
  }

  it.each<[string, Question]>([
    ['single choice', single],
    ['open with a hint', hint],
    ['ordering', ordering],
    ['matching', matching],
    ['texture', texture],
  ])('%s: unchanged, both are the same', (_type, q) => {
    expect(seen(q)).toBe(wordingOfQuestion(q).id);
  });

  it.each<[string, Question, Question]>([
    ['the hint', hint, { ...hint, placeholder: 'česky' }],
    ['a removed hint', hint, other],
    ['the ordering key', ordering, { ...ordering, key: { correctOrder: ['o1', 'o2', 'o3', 'o4'] } }],
    ['a matching pair', matching, { ...matching, key: { correctMatches: { o1: 'o1', o2: 'o3', o3: 'o2' } } }],
    ['the correct area', texture, { ...texture, key: { areaId: 'a2' } }],
    ['the texture', texture, { ...texture, textureId: 't2' }],
  ])('a change of %s is another wording on both sides', (_what, was, is) => {
    expect(wordingOfQuestion(is).id).not.toBe(wordingOfQuestion(was).id);
    expect(seen(is)).not.toBe(seen(was));
    expect(seen(is)).toBe(wordingOfQuestion(is).id);
  });

  it.each<[string, Question, Question]>([
    ['ordering items', ordering, { ...ordering, items: [...ordering.items].reverse() }],
    ['the matching right column', matching, { ...matching, rightItems: [...matching.rightItems].reverse() }],
  ])('the author order of %s, which the attempt shuffles, changes nothing', (_what, was, is) => {
    expect(wordingOfQuestion(is).id).toBe(wordingOfQuestion(was).id);
    expect(seen(is)).toBe(wordingOfQuestion(was).id);
  });
});
