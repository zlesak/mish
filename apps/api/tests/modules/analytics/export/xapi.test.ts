import { describe, expect, it } from 'vitest';
import type { LearningStatement } from '@mish/service-kit';
import { createXapiMapper, isoDuration, uuidV5 } from '../../../../src/modules/analytics/export/xapi';
import { xapiStatementSchema } from '../../../../src/modules/analytics/export/xapi-schema';

// AN-061, AN-062 (ADR 0008 R80): the mapping of stored statements to xAPI 1.0.3 for the research export, without Mongo.

const ORIGIN = 'https://mish.example.cz';
const K1 = 'learner-01-aaaaaaaaaaa';
const K2 = 'learner-02-aaaaaaaaaaa';
const KEY_A = Buffer.alloc(32, 1);
const KEY_B = Buffer.alloc(32, 2);

// A time inside the hour: the export must not carry it (R80 as decided by the user, DEVCR-AN-9 MAJOR-1).
const base = { stored: new Date('2026-10-01T10:37:13Z'), ts: new Date('2026-10-01T10:37:12.345Z') };
const completedQuiz: LearningStatement = {
  ...base,
  _id: 'st-quiz-1',
  k: K1,
  v: 'completed',
  o: { t: 'quiz', id: 'qz1' },
  r: {
    completion: 'submitted',
    score: 0.5,
    durationMs: 61_234,
    q: [
      { id: 'q1', o: 'correct', resp: ['a'], key: ['a'], lastMs: 1000 },
      { id: 'q2', o: 'incorrect', resp: ['x=1', 'y=2'], key: ['x=2', 'y=1'], off: true },
      { id: 'q3', o: 'unanswered' },
    ],
  },
  c: { quizId: 'qz1', chapterId: 'ch1', attempt: 2, src: 'server', rel: '2026.12.01-abc1234' },
};
const others: LearningStatement[] = [
  {
    ...base,
    _id: 'st-2',
    k: K1,
    v: 'experienced',
    o: { t: 'chapter', id: 'ch1' },
    c: { chapterId: 'ch1', src: 'server', rel: 'r1' },
  },
  {
    ...base,
    _id: 'st-3',
    k: K2,
    v: 'completed',
    o: { t: 'subchapter', id: 's1', p: 'ch1' },
    c: { chapterId: 'ch1', src: 'server', rel: 'r1' },
  },
  {
    ...base,
    _id: 'st-4',
    k: K2,
    v: 'attempted',
    o: { t: 'quiz', id: 'qz1' },
    c: { quizId: 'qz1', attempt: 1, src: 'server', rel: 'r1' },
  },
  {
    ...base,
    _id: 'st-5',
    k: K2,
    v: 'experienced',
    o: { t: 'subchapter', id: 's1', p: 'ch1' },
    r: { durationMs: 30_000 },
    c: { chapterId: 'ch1', src: 'client', rel: 'r1' },
  },
  {
    ...base,
    _id: 'st-6',
    k: K1,
    v: 'interacted',
    o: { t: 'model', id: 'm1' },
    r: { durationMs: 5000, rot: 3, zoom: 2, tex: 1 },
    c: { modelId: 'm1', modelVersion: 4, src: 'client', rel: 'r1' },
  },
  {
    ...base,
    _id: 'st-7',
    k: K1,
    v: 'interacted',
    o: { t: 'model-area', id: 'tx1', p: 'm1' },
    r: { uv: [0.5, 0.25] },
    c: { modelId: 'm1', src: 'client', rel: 'r1' },
  },
];

describe('xAPI mapping of the research export', () => {
  it('AN-062: every exported statement is valid xAPI 1.0.3 (own strict schema), for every verb and object type', () => {
    const mapper = createXapiMapper(ORIGIN, KEY_A);
    const all = [completedQuiz, ...others].flatMap((s) => mapper.map(s));
    // The completed quiz: 1 completed + 2 answered (q3 was skipped).
    expect(all).toHaveLength(3 + others.length);
    for (const x of all) expect(xapiStatementSchema.parse(x)).toEqual(x);
    // The schema itself refuses an exact time, a fractional duration and an answer key (R80, DEVCR-AN-9 MAJOR-1/2).
    const [completed, answered] = all;
    expect(xapiStatementSchema.safeParse({ ...completed, timestamp: '2026-10-01T10:37:12.345Z' }).success).toBe(false);
    expect(
      xapiStatementSchema.safeParse({ ...completed, result: { ...completed!.result, duration: 'PT61.23S' } }).success,
    ).toBe(false);
    expect(
      xapiStatementSchema.safeParse({
        ...answered,
        object: {
          ...answered!.object,
          definition: { type: 'http://adlnet.gov/expapi/activities/cmi.interaction', correctResponsesPattern: ['a'] },
        },
      }).success,
    ).toBe(false);
    expect(new Set(all.map((x) => x.verb.id))).toEqual(
      new Set(
        ['completed', 'answered', 'experienced', 'attempted', 'interacted'].map(
          (v) => `http://adlnet.gov/expapi/verbs/${v}`,
        ),
      ),
    );
    const area = all.find((x) => x.object.id.includes('model-area'))!;
    expect(area.object.id).toBe(`${ORIGIN}/xapi/activities/model-area/m1/tx1`);
    expect(area.context?.contextActivities?.parent?.[0]?.id).toBe(`${ORIGIN}/xapi/activities/model/m1`);
    const model = all.find((x) => x.object.id.endsWith('/model/m1'))!;
    expect(model.result).toEqual({
      duration: 'PT5S',
      extensions: {
        [`${ORIGIN}/xapi/extensions/rotations`]: 3,
        [`${ORIGIN}/xapi/extensions/zooms`]: 2,
        [`${ORIGIN}/xapi/extensions/texture-switches`]: 1,
      },
    });
  });

  it('AN-062: a completed quiz becomes 1 completed + 1 answered per answered question, each referring to its completed', () => {
    const [completed, ...answered] = createXapiMapper(ORIGIN, KEY_A).map(completedQuiz);
    expect(completed!.verb.id).toBe('http://adlnet.gov/expapi/verbs/completed');
    expect(completed!.result).toMatchObject({ score: { scaled: 0.5 }, completion: true, duration: 'PT61S' });
    expect(completed!.context?.contextActivities?.grouping?.[0]?.id).toBe(`${ORIGIN}/xapi/activities/chapter/ch1`);
    expect(answered.map((a) => a.object.id)).toEqual(
      ['q1', 'q2'].map((q) => `${ORIGIN}/xapi/activities/question/qz1/${q}`),
    );
    for (const a of answered) {
      expect(a.verb.id).toBe('http://adlnet.gov/expapi/verbs/answered');
      expect(a.context?.statement).toEqual({ objectType: 'StatementRef', id: completed!.id });
      expect(a.context?.contextActivities?.parent?.[0]?.id).toBe(`${ORIGIN}/xapi/activities/quiz/qz1`);
      expect(a.actor).toEqual(completed!.actor);
    }
    expect(answered.map((a) => a.result?.success)).toEqual([true, false]);
    expect(answered[1]!.result?.response).toBe('x[.]1[,]y[.]2');
    // No answer key (DEVCR-AN-9 MAJOR-2): correctness is in result.success only.
    expect(answered[1]!.object.definition).toEqual({ type: 'http://adlnet.gov/expapi/activities/cmi.interaction' });
    expect(answered[1]!.result?.extensions?.[`${ORIGIN}/xapi/extensions/offline`]).toBe(true);
    expect(new Set([completed!.id, ...answered.map((a) => a.id)]).size).toBe(3);
  });

  it('AN-062: a skipped question has no answered statement; the same question id in two quizzes is two activities', () => {
    const m = createXapiMapper(ORIGIN, KEY_A);
    const verbs = m.map(completedQuiz).map((x) => x.verb.id.split('/').pop());
    expect(verbs).toEqual(['completed', 'answered', 'answered']);
    const sameIds = (quizId: string): LearningStatement => ({
      ...completedQuiz,
      _id: `st-${quizId}`,
      o: { t: 'quiz', id: quizId },
      c: { ...completedQuiz.c, quizId },
    });
    const a = m.map(sameIds('qz-a')).slice(1);
    const b = m.map(sameIds('qz-b')).slice(1);
    expect(a.map((x) => x.object.id)).toEqual([
      `${ORIGIN}/xapi/activities/question/qz-a/q1`,
      `${ORIGIN}/xapi/activities/question/qz-a/q2`,
    ]);
    for (const x of b) expect(a.map((y) => y.object.id)).not.toContain(x.object.id);
  });

  it('AN-062: ids are UUID v5 from the export key and the statementId (+ questionId): stable in one export, not across', () => {
    const a = createXapiMapper(ORIGIN, KEY_A);
    const ids = (m: ReturnType<typeof createXapiMapper>) => m.map(completedQuiz).map((x) => x.id);
    expect(ids(a)).toEqual(ids(a));
    expect(ids(createXapiMapper(ORIGIN, KEY_A))).toEqual(ids(a));
    const b = ids(createXapiMapper(ORIGIN, KEY_B));
    for (const id of ids(a)) expect(b).not.toContain(id);
    // Two exports without a given key (as the job runs) share no id either.
    const r1 = ids(createXapiMapper(ORIGIN));
    const r2 = ids(createXapiMapper(ORIGIN));
    for (const id of r1) expect(r2).not.toContain(id);
  });

  it('AN-061: the actor is the stored pseudonym re-keyed per export: never k, same learner = same name in one export', () => {
    const m = createXapiMapper(ORIGIN);
    const byLearner = [completedQuiz, ...others].map((s) => ({ k: s.k, out: m.map(s) }));
    const all = byLearner.flatMap((e) => e.out);
    const names = (k: string) =>
      new Set(byLearner.filter((e) => e.k === k).flatMap((e) => e.out.map((x) => x.actor.account.name)));
    expect(names(K1).size).toBe(1);
    expect(names(K2).size).toBe(1);
    expect([...names(K1)][0]).not.toBe([...names(K2)][0]);
    const json = JSON.stringify(all);
    expect(json).not.toContain(K1);
    expect(json).not.toContain(K2);
    expect(json).not.toContain('st-quiz-1');
    for (const x of all) expect(x.actor.account.homePage).toBe(ORIGIN);
    // Another export (another random key) gives the same learner another name.
    const other = createXapiMapper(ORIGIN).map(completedQuiz)[0]!.actor.account.name;
    expect(other).not.toBe(m.map(completedQuiz)[0]!.actor.account.name);
  });

  it('AN-062: no exact time, no attempt number and no answer key leave the system (R80, DEVCR-AN-9 MAJOR-1/2)', () => {
    const all = [completedQuiz, ...others].flatMap((s) => createXapiMapper(ORIGIN, KEY_A).map(s));
    for (const x of all) {
      // The hour of the record, in UTC – never the minute, second or millisecond.
      expect(x.timestamp).toBe('2026-10-01T10:00:00.000Z');
      if (x.result?.duration !== undefined) expect(x.result.duration).toMatch(/^PT\d+S$/);
      const extensions = { ...x.context?.extensions, ...x.result?.extensions };
      for (const key of Object.keys(extensions)) expect(key).not.toMatch(/attempt|last-answer|-ms$/);
      expect(x.object.definition).not.toHaveProperty('correctResponsesPattern');
    }
    const json = JSON.stringify(all);
    expect(json).not.toContain('10:37');
    expect(json).not.toContain('.345');
    // The key tokens of q2 (x=2, y=1) appear nowhere; its response (x=1, y=2) does.
    expect(json).not.toContain('x[.]2[,]y[.]1');
    expect(json).toContain('x[.]1[,]y[.]2');
    // No time of the last answer of a question (DEVCR-AN-9 R2): with the duration it would fingerprint the attempt.
    const [, q1] = createXapiMapper(ORIGIN, KEY_A).map(completedQuiz);
    expect(Object.keys(q1!.result!.extensions!)).toEqual([`${ORIGIN}/xapi/extensions/outcome`]);
    expect(json).not.toContain('last-answer');
  });

  it('uuidV5 matches the RFC 4122 vector; durations are whole seconds', () => {
    const dns = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex');
    expect(uuidV5(dns, 'www.example.com')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
    expect(isoDuration(0)).toBe('PT0S');
    expect(isoDuration(1_005)).toBe('PT1S');
    expect(isoDuration(1_500)).toBe('PT2S');
    expect(isoDuration(61_234)).toBe('PT61S');
    expect(isoDuration(1_800_000)).toBe('PT1800S');
  });
});
