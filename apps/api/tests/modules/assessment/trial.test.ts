// A trial of a quiz (QZ-080…, ASM-090…): the quiz as a student gets it, scored, and nothing kept of it.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  AREA,
  correctAnswers,
  expectProblem,
  expectShape,
  fullQuiz,
  K,
  learningSwitch,
  letterFor,
  realModels,
  startHarness,
  type Harness,
} from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});
beforeEach(() => {
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1');
  learningSwitch.collect = true;
});

type Who = () => Promise<Record<string, string>>;
const owner: Who = () => h.auth('alice', ['teacher']);
const colleague: Who = () => h.auth('dana', ['teacher']);
const admin: Who = () => h.auth('root', ['admin']);
const student: Who = () => h.auth('bart', ['student']);

async function start(who: Who = owner, quizId = 'quiz-1') {
  return h
    .http()
    .post('/api/attempts/trials')
    .set(await who())
    .send({ quizId });
}

interface Trial {
  quizId: string;
  quizVersion: number;
  leftOut: number[];
  questions: {
    questionId: string;
    items?: { itemId: string }[];
    rightItems?: { itemId: string }[];
    letters?: { letter: string; color: string }[];
  }[];
}

/** What the page showed: the orders and letters that go back with the answers. */
const shown = (t: Trial) =>
  t.questions.map((q) => {
    const list = q.items ?? q.rightItems;
    return {
      questionId: q.questionId,
      ...(list ? { order: list.map((i) => i.itemId) } : {}),
      ...(q.letters ? { colors: q.letters.map((l) => l.color).join('') } : {}),
    };
  });

async function score(t: Trial, answers: unknown[], who: Who = owner, over: Record<string, unknown> = {}) {
  return h
    .http()
    .post('/api/attempts/trials/score')
    .set(await who())
    .send({ quizId: t.quizId, quizVersion: t.quizVersion, presentation: shown(t), answers, ...over });
}

/** Documents by collection; the mirror of signed-in users is written by every request. */
const stored = async () => {
  const out: Record<string, number> = {};
  for (const { name } of await h.t.db.listCollections().toArray()) {
    const count = await h.t.db.collection(name).countDocuments();
    if (name !== 'users' && count > 0) out[name] = count;
  }
  return out;
};

describe('QZ-080: who may try a quiz', () => {
  it('a student gets 403 for a trial and for its score, whatever the quiz', async () => {
    const res = await start(student);
    expect(res.status).toBe(403);
    expectProblem(res.body);
    h.quizzes.put('quiz-d', { state: 'draft' });
    expect((await start(student, 'quiz-d')).status).toBe(403);
    const t = (await start()).body as Trial;
    expect((await score(t, [], student)).status).toBe(403);
  });

  it('the owner and an admin try a draft, also one with no access to its chapter', async () => {
    h.quizzes.put('quiz-1', { state: 'draft', chapterAccess: false });
    for (const who of [owner, admin]) {
      const res = await start(who);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expectShape('QuizTrial', res.body);
      expect(res.body.leftOut).toEqual([]);
      expect(res.body.questions).toHaveLength(6);
    }
  });

  it('another teacher tries only a published quiz of a chapter she may read', async () => {
    expect((await start(colleague)).status).toBe(200);
    h.quizzes.put('quiz-d', { state: 'draft' });
    expect((await start(colleague, 'quiz-d')).status).toBe(403);
    h.quizzes.put('quiz-h', { chapterAccess: false });
    expect((await start(colleague, 'quiz-h')).status).toBe(403);
    const t = (await start()).body as Trial;
    h.quizzes.quizzes.get('quiz-1')!.state = 'draft';
    expect((await score(t, [], colleague)).status).toBe(403);
  });

  it('an unknown quiz is 404', async () => {
    expect((await start(owner, 'nothing')).status).toBe(404);
  });
});

describe('ASM-090: a trial is scored and nothing of it is kept', () => {
  it('writes nothing: no attempt, result, job, event or learning record', async () => {
    const before = await stored();
    const t = (await start()).body as Trial;
    const res = await score(t, correctAnswers(t));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape('QuizTrialResult', res.body);
    expect(res.body).toMatchObject({ totalScore: 27, maxScore: 27, percentage: 100 });
    expect(await stored()).toEqual(before);
  });

  it('the questions are the student shape: no key, no area name', async () => {
    const res = await start(colleague);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(K);
    expect(text).not.toContain('Lalok');
    expect(text).not.toContain('correct');
  });

  it('a wrong texture letter and an unanswered question score nothing', async () => {
    const t = (await start()).body as Trial;
    const other = t.questions.find((q) => q.questionId === 'q6')!.letters!.find((l) => l.color !== AREA)!.letter;
    const res = await score(t, [{ questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: other } }]);
    expect(res.body.totalScore).toBe(0);
    expect(res.body.items.map((i: { outcome: string }) => i.outcome)).toEqual([
      'unanswered',
      'unanswered',
      'unanswered',
      'unanswered',
      'unanswered',
      'incorrect',
    ]);
    const right = await score(t, [{ questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterFor(t) } }]);
    expect(right.body.totalScore).toBe(7);
  });

  it('the result shows the questions in the order the trial showed them', async () => {
    const t = (await start()).body as Trial;
    const res = await score(t, []);
    const order = (qs: Trial['questions']) => qs.find((q) => q.questionId === 'q5')!.items!.map((i) => i.itemId);
    const q5 = res.body.items.find((i: { questionId: string }) => i.questionId === 'q5');
    expect(q5.question.items.map((i: { itemId: string }) => i.itemId)).toEqual(order(t.questions));
  });
});

describe('ASM-091: the evaluation of a trial and the setting of the quiz', () => {
  it('another teacher, hidden right answers: says so before the start and is not scored', async () => {
    const t = (await start(colleague)).body as Trial & { scored: boolean };
    expect(t.scored).toBe(false);
    const wrong = t.questions.find((q) => q.questionId === 'q6')!.letters!.find((l) => l.color !== AREA)!.letter;
    const texture = (letter: string) => [{ questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter } }];
    const attempts = [
      await score(t, texture(letterFor(t)), colleague),
      await score(t, texture(wrong), colleague),
      await score(t, correctAnswers(t), colleague),
      await score(t, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'nope' } }], colleague),
      await score(t, [], colleague, { quizVersion: 99 }),
    ];
    const said = attempts.map((res) => {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expectProblem(res.body);
      const { instance: _, ...rest } = res.body as Record<string, unknown>;
      return rest;
    });
    expect(said[0]).toMatchObject({ code: 'NOT_PERMITTED' });
    for (const body of said) expect(body).toEqual(said[0]);
  });

  it('another teacher is scored when the quiz shows the right answers to students', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: true }) });
    const t = (await start(colleague)).body as Trial & { scored: boolean };
    expect(t.scored).toBe(true);
    const res = await score(t, [], colleague);
    expect(res.body).toMatchObject({ studentsSeeAnswers: true });
    expect(res.body.items[0].correctAnswer).toEqual({ type: 'SINGLE_CHOICE', itemId: 'o1-2' });
  });

  it('the owner and an admin are scored, see the right answers and are told that students will not', async () => {
    for (const who of [owner, admin]) {
      const t = (await start(who)).body as Trial & { scored: boolean };
      expect(t.scored).toBe(true);
      const res = await score(t, [], who);
      expectShape('QuizTrialResult', res.body);
      expect(res.body).toMatchObject({ studentsSeeAnswers: false });
      expect(res.body.items[2].correctAnswer.acceptableAnswers).toContain(K);
    }
  });
});

describe('QZ-081: questions that cannot be asked are left out', () => {
  it('an unfinished question and one on a missing model are named by their numbers', async () => {
    const quiz = fullQuiz();
    const questions = quiz.questions.map((q) =>
      q.questionId === 'q2' ? ({ ...q, questionText: '', key: { correctItemIds: [] } } as typeof q) : q,
    );
    h.quizzes.put('quiz-1', { quiz: { ...quiz, questions }, state: 'draft', models: new Map() });
    const res = await start();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.leftOut).toEqual([2, 6]);
    expect(res.body.questions.map((q: { number: number }) => q.number)).toEqual([1, 2, 3, 4]);
    const done = await score(res.body as Trial, []);
    expect(done.status).toBe(200);
    expect(done.body.maxScore).toBe(17);
  });

  it('a quiz with nothing to ask gives no question and no error', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ questions: [] }), state: 'draft' });
    const res = await start();
    expect(res.status).toBe(200);
    expect(res.body.questions).toEqual([]);
  });
});

describe('ASM-092: a quiz changed during the trial', () => {
  it('is not scored: 409', async () => {
    const t = (await start()).body as Trial;
    h.quizzes.quizzes.get('quiz-1')!.version = 2;
    const res = await score(t, []);
    expect(res.status).toBe(409);
    expectProblem(res.body);
    expect(res.body.code).toBe('VERSION_CONFLICT');
  });

  it('nor when the areas of its model changed', async () => {
    const t = (await start()).body as Trial;
    const presentation = shown(t).map((p) =>
      p.colors ? { ...p, colors: p.colors.replace(/#[0-9a-f]{6}/i, '#123456') } : p,
    );
    expect((await score(t, [], owner, { presentation })).status).toBe(409);
  });

  it('the same question answered twice is 422', async () => {
    const t = (await start()).body as Trial;
    const answer = { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } };
    const res = await score(t, [answer, answer]);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.errors).toEqual([{ pointer: '/answers/1', code: 'QUESTION_DUPLICATE' }]);
  });

  it('a hostile answer is 422, as for an attempt', async () => {
    const t = (await start()).body as Trial;
    const res = await score(t, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'nope' } }]);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('ANSWER_INVALID');
  });
});

describe('QZ-080: a published quiz that students cannot start (QZ-043)', () => {
  const broken = { issues: [{ pointer: '/questions/5', code: 'MODEL_NOT_PUBLISHED' }] };
  const realStart = async (who: Who) =>
    h
      .http()
      .post('/api/attempts')
      .set(await who())
      .send({ quizId: 'quiz-1' });

  it('the owner and an admin try it all the same and are told', async () => {
    h.quizzes.put('quiz-1', broken as never);
    for (const who of [owner, admin]) {
      const res = await start(who);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.startable).toBe(false);
      expect((await score(res.body as Trial, [], who)).status).toBe(200);
    }
  });

  it('another teacher is answered as by a real start', async () => {
    const t = (await start(colleague)).body as Trial;
    h.quizzes.put('quiz-1', broken as never);
    const real = await realStart(colleague);
    expect(real.body.code).toBe('QUIZ_NEEDS_REPAIR');
    for (const res of [await start(colleague), await score(t, [], colleague)]) {
      expect(res.status, JSON.stringify(res.body)).toBe(real.status);
      expect(res.body.code).toBe('QUIZ_NEEDS_REPAIR');
    }
  });

  it('a draft and a quiz in order say nothing about starting', async () => {
    expect((await start()).body.startable).toBe(true);
    h.quizzes.put('quiz-1', { ...broken, state: 'draft' } as never);
    expect((await start()).body.startable).toBe(true);
  });
});

describe('the largest trial', () => {
  /** 100 open questions, each answered with the longest text of two-byte letters. */
  const large = async (who: Who) => {
    const open = fullQuiz().questions[2]!;
    const questions = Array.from({ length: 100 }, (_, i) => ({ ...open, questionId: `q${i}` }));
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ questions }) });
    const t = (await start()).body as Trial;
    const text = 'ř'.repeat(1000);
    return score(
      t,
      t.questions.map((q) => ({ questionId: q.questionId, answer: { type: 'OPEN_TEXT', text } })),
      who,
    );
  };

  it('is scored, whatever the size of the other bodies is limited to', async () => {
    const res = await large(owner);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.items).toHaveLength(100);
  });

  it('is not even parsed for a caller without a role of the operation', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const parsedLarge = () => parse.mock.calls.some(([text]) => typeof text === 'string' && text.length > 100 * 1024);
    try {
      expect((await large(student)).status).toBe(403);
      expect(parsedLarge()).toBe(false);
      await large(owner);
      expect(parsedLarge()).toBe(true);
    } finally {
      parse.mockRestore();
    }
  });
});

describe('QZ-081: a draft of the real quizzes module with a model not published yet', () => {
  let real: Harness;
  beforeAll(async () => {
    real = await startHarness(
      inject('mongoUrl'),
      { captureLogger, createTestIssuer, testConfig, testDatabase },
      'real',
    );
  });
  afterAll(async () => {
    realModels.get('m1')!.published = true;
    await real.close();
  });

  it('asks its texture question too', async () => {
    const headers = await real.auth('alice', ['teacher']);
    realModels.get('m1')!.published = false;
    const { name, description, chapterId, timeLimit, maxAttempts, showCorrectAnswers, questions } = fullQuiz();
    const typed = questions.map((q) => ({ ...q, key: { type: q.type, ...q.key } }));
    const body = { name, description, chapterId, timeLimit, maxAttempts, showCorrectAnswers, questions: typed };
    const created = await real.http().post('/api/quizzes').set(headers).send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const res = await real.http().post('/api/attempts/trials').set(headers).send({ quizId: created.body.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.leftOut).toEqual([]);
    expect(res.body.questions).toHaveLength(6);
  });
});
