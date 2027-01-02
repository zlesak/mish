// Results end to end (M3-5 Done): who sees which result (R49, ASM-055) with alice / dana / bart / carol, the owner
// projection from quiz events (versions, tombstone), correct answers only under R47, the admin's audited reads (Q4),
// filters (R46), the per-quiz overview (ASM-060), and every matrix cell of the assessment operations over HTTP.
import {
  captureLogger,
  ciMs,
  cpuMsOf,
  createTestIssuer,
  describeScaling,
  MAX_GROWTH_4N,
  measureScaling,
  testConfig,
} from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { Collection } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  cellCases,
  IDEMPOTENCY_COLLECTION,
  JOBS_COLLECTION,
  OUTBOX_COLLECTION,
  requiredRoles,
  type CellCase,
} from '@mish/service-kit';
import {
  ATTEMPTS_COLLECTION,
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  type AttemptDocument,
  type QuizOwnerDocument,
  type ResultDocument,
} from '../../../src/modules/assessment/attempt';
import { AssessmentPublicApi } from '../../../src/modules/assessment/index';
import {
  analyseQuestions,
  FirstAttemptCollector,
  type AnalysisInput,
} from '../../../src/modules/assessment/item-analysis';
import { OverviewAccumulator, withAnalysis, type OverviewInput } from '../../../src/modules/assessment/overview';
import {
  NAMES,
  areaNamesByTexture,
  AREA,
  AREAS,
  correctAnswers,
  expectShape,
  fakeAreaNames,
  fakeModelsApi,
  letterFor,
  fullQuiz,
  K,
  matrix,
  MODEL,
  realModels,
  startHarness,
  type Harness,
} from './harness.fixture';
import { AUTHORS, AUTHORS_ASCENDING, EMPTY_AFTER_FOLDING, HITS, MISSES } from '../../shared/name-queries';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  for (const c of [
    ATTEMPTS_COLLECTION,
    RESULTS_COLLECTION,
    QUIZ_OWNERS_COLLECTION,
    JOBS_COLLECTION,
    IDEMPOTENCY_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_consumed',
  ]) {
    await h.t.db.collection(c).deleteMany({});
  }
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1');
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const alice = () => h.auth('alice', ['teacher']);
const dana = () => h.auth('dana', ['teacher']);
const bart = () => h.auth('bart', ['student']);
const bert = () => h.auth('bert', ['student']);
const carol = () => h.auth('carol', ['admin']);
const results = () => h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);
const owners = () => h.t.db.collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION);

/**
 * bart (or `who`) takes the quiz and submits the given number of correct answers; returns the result id. `submitter`:
 * the same user's token at the submission, when the roles changed in between (#383).
 */
async function takeQuiz(quizId = 'quiz-1', who = bart, correct = 6, submitter = who): Promise<string> {
  const started = await h
    .http()
    .post('/api/attempts')
    .set(await who())
    .send({ quizId });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const res = await h
    .http()
    .post(`/api/attempts/${started.body.attemptId}/submit`)
    .set({ ...(await submitter()), 'Idempotency-Key': `key-${started.body.attemptId}` })
    .send({ answers: correctAnswers(started.body).slice(0, correct) });
  expect(res.status).toBe(201);
  return res.body.id as string;
}
async function ownerEvent(
  quizId: string,
  ownerId: string,
  version: number,
  type: 'QuizChanged' | 'QuizDeleted' = 'QuizChanged',
) {
  await h.publish(type, {
    quizId,
    name: 'Kvíz o mozku',
    state: 'published',
    ownerId,
    chapterId: 'ch-1',
    modelIds: [],
    version,
  });
  await h.relay();
}
const get = async (url: string, who: () => Promise<Record<string, string>>) =>
  h
    .http()
    .get(url)
    .set(await who());
const ids = (body: { elements: { id: string }[] }) => body.elements.map((e) => e.id);
const auditLines = () =>
  h.log.lines().filter((l) => l['event.dataset'] === 'mish.audit' && String(l['event.action']).startsWith('result.'));

// ---------------------------------------------------------------------------------------------- visibility (R49)

describe('who sees a result (R49, ASM-055, AUTH-014)', () => {
  it('ASM-055: bart sees his own, alice (owner) sees it with the name, dana sees nothing (list empty, detail 403, overview 403)', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    const own = await get('/api/results', bart);
    expect(ids(own.body)).toEqual([id]);
    expect(own.body.elements[0]).not.toHaveProperty('userName');
    expectShape('QuickQuizResultPage', own.body);

    const teacher = await get('/api/results', alice);
    expect(ids(teacher.body)).toEqual([id]);
    expect(teacher.body.elements[0].userName).toBe('Bart Student');
    expect((await get(`/api/results/${id}`, alice)).status).toBe(200);
    expect((await get('/api/results/overview?quizId=quiz-1', alice)).status).toBe(200);

    const other = await get('/api/results', dana);
    expect(other.body).toEqual({ total: 0, page: 0, elements: [] });
    const detail = await get(`/api/results/${id}`, dana);
    expect(detail.status).toBe(403);
    expect(detail.body.code).toBe('NOT_PERMITTED');
    expect((await get(`/api/results/${id}/summary`, dana)).status).toBe(403);
    expect((await get('/api/results/overview?quizId=quiz-1', dana)).status).toBe(403);
    // another student
    expect((await get(`/api/results/${id}`, bert)).status).toBe(403);
    expect(ids((await get(`/api/results?userId=bart`, bert)).body)).toEqual([]);
    expect((await get('/api/results/overview?quizId=quiz-1', bart)).body.code).toBe('ROLE_REQUIRED');
  });

  it('QZ-044/ASM-055: after changeQuizOwner (QuizChanged v2) dana sees the results and alice no longer; a late v1 changes nothing', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    await ownerEvent('quiz-1', 'dana', 2);
    expect(ids((await get('/api/results', dana)).body)).toEqual([id]);
    expect((await get(`/api/results/${id}`, dana)).status).toBe(200);
    expect(ids((await get('/api/results', alice)).body)).toEqual([]);
    expect((await get(`/api/results/${id}`, alice)).status).toBe(403);
    await ownerEvent('quiz-1', 'alice', 1);
    expect(await owners().findOne({ _id: 'quiz-1' })).toMatchObject({ ownerId: 'dana', version: 2 });
  });

  it('ASM-043: after QuizDeleted the result stays readable by the student and the last owner; a delayed change cannot revive the quiz', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    h.quizzes.quizzes.get('quiz-1')!.deleted = true;
    await ownerEvent('quiz-1', 'dana', 3, 'QuizDeleted');
    await ownerEvent('quiz-1', 'alice', 2);
    expect(await owners().findOne({ _id: 'quiz-1' })).toMatchObject({ ownerId: 'dana', version: 3, deleted: true });
    const mine = await get(`/api/results/${id}`, bart);
    expect(mine.status).toBe(200);
    expect(mine.body.items).toHaveLength(6);
    expect(mine.body.maxScore).toBe(27);
    expect(mine.body.showsCorrectAnswers).toBe(false);
    expect((await get(`/api/results/${id}`, dana)).status).toBe(200);
    expect((await get(`/api/results/${id}`, alice)).status).toBe(403);
    // the projection keeps the tombstone without expiry (results outlive the quiz)
    expect(await owners().findOne({ _id: 'quiz-1' })).not.toHaveProperty('expireAt');
  });

  it('AS-05: a result of a quiz whose QuizChanged has not arrived yet is seen by the student and the admin only', async () => {
    const id = await takeQuiz();
    expect((await get(`/api/results/${id}`, alice)).status).toBe(403);
    expect((await get(`/api/results/${id}`, carol)).status).toBe(200);
    expect((await get(`/api/results/${id}`, bart)).status).toBe(200);
  });

  it('owner events are idempotent by eventId (redelivery) and consumed by this module only once', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await h.t.db
      .collection(OUTBOX_COLLECTION)
      .updateMany({}, { $set: { status: 'pending', availableAt: new Date(0) } });
    await h.relay();
    expect(await h.t.db.collection('kit_consumed').countDocuments({ consumer: 'assessment.quiz-owners' })).toBe(1);
  });
});

// --------------------------------------------------------------------------------------------- correct answers (R47)

describe('correct answers (R47, ASM-053)', () => {
  it('ASM-053: setting off → bart without correctAnswer; alice (owner) and carol (admin) with it; dana not at all', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz(undefined, undefined, 2);
    const student = (await get(`/api/results/${id}`, bart)).body;
    expect(student.showsCorrectAnswers).toBe(false);
    expect(JSON.stringify(student)).not.toMatch(/"correctAnswer"|kanarek/i);
    for (const who of [alice, carol]) {
      const body = (await get(`/api/results/${id}`, who)).body;
      expect(body.showsCorrectAnswers).toBe(true);
      expect(body.items.every((i: { correctAnswer?: unknown }) => i.correctAnswer !== undefined)).toBe(true);
      expect(body.items[2].correctAnswer).toEqual({
        type: 'OPEN_TEXT',
        acceptableAnswers: [K, `${K} b`],
        exactMatch: false,
      });
      expectShape('QuizResult', body);
    }
  });

  it('ASM-053: turned on after the submission, the student sees it at the next read (value at display time); off again hides it', async () => {
    const id = await takeQuiz();
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: true });
    const on = (await get(`/api/results/${id}`, bart)).body;
    expect(on.showsCorrectAnswers).toBe(true);
    expect(on.items[0].correctAnswer).toEqual({ type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: false });
    expect(JSON.stringify((await get(`/api/results/${id}`, bart)).body)).not.toMatch(/"correctAnswer"/);
  });

  it('R47: for a deleted quiz the attempt snapshot decides', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: true }) });
    const id = await takeQuiz();
    h.quizzes.quizzes.get('quiz-1')!.deleted = true;
    expect((await get(`/api/results/${id}`, bart)).body.showsCorrectAnswers).toBe(true);
    h.quizzes.put('quiz-2');
    const off = await takeQuiz('quiz-2');
    h.quizzes.quizzes.get('quiz-2')!.deleted = true;
    expect((await get(`/api/results/${off}`, bart)).body.showsCorrectAnswers).toBe(false);
  });

  it('AUTH-015: lists and the summary never carry items or the key, even for the owner', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    for (const body of [
      (await get('/api/results', alice)).body,
      (await get(`/api/results/${id}/summary`, alice)).body,
    ]) {
      expect(JSON.stringify(body)).not.toMatch(/"items"|"correctAnswer"|kanarek/i);
    }
    expectShape('QuickQuizResult', (await get(`/api/results/${id}/summary`, alice)).body);
  });
});

// --------------------------------------------------------------------------- the name of the correct area (ASM-071)

describe('the names of areas in a result (#671, #877, ASM-071, ASM-053)', () => {
  /** Names that occur nowhere else: the key's area, the one the student chooses and a third one of the texture. */
  const NAME = 'JMENO-SPRAVNE';
  const OWN = 'JMENO-JINE 1';
  const OTHERS = /JMENO-JINE 2|area-lalok|area-krk|area-nos/;
  const named = {
    ...MODEL,
    areas: { t1: AREAS.map((a, i) => ({ ...a, name: i === 0 ? NAME : `JMENO-JINE ${i}` })) },
  };
  const publish = (showCorrectAnswers: boolean) =>
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers }), models: new Map([['m1', named]]) });
  type Item = { questionId: string; correctAnswer?: Record<string, unknown>; answerAreaName?: string };
  const itemOf = (body: { items: Item[] }) => body.items.find((i) => i.questionId === 'q6')!;
  const q6 = (body: { items: Item[] }) => itemOf(body).correctAnswer;
  /** A result of bart's that chose the second area, not the correct one. */
  async function takeWrong(): Promise<string> {
    const started = await h
      .http()
      .post('/api/attempts')
      .set(await bart())
      .send({ quizId: 'quiz-1' });
    const res = await h
      .http()
      .post(`/api/attempts/${started.body.attemptId}/submit`)
      .set({ ...(await bart()), 'Idempotency-Key': `key-${started.body.attemptId}` })
      .send({
        answers: [
          { questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: letterFor(started.body, AREAS[1]!.color) } },
        ],
      });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  /** What happens between the submission and the reading. */
  const worlds = {
    'as taken': async () => {},
    'the area renamed, removed, the model unpublished and then deleted': async () => {
      h.quizzes.quizzes.get('quiz-1')!.models = new Map();
      realModels.delete('m1');
      areaNamesByTexture.clear();
    },
    'the quiz deleted': async () => {
      h.quizzes.quizzes.get('quiz-1')!.deleted = true;
      await ownerEvent('quiz-1', 'alice', 2, 'QuizDeleted');
    },
  };

  for (const [world, change] of Object.entries(worlds)) {
    for (const published of [true, false]) {
      it(`answers ${published ? 'published' : 'hidden'}, ${world}: student, owner, other teacher, administrator`, async () => {
        const model = realModels.get('m1')!;
        const names = new Map(areaNamesByTexture);
        try {
          await ownerEvent('quiz-1', 'alice', 1);
          publish(published);
          const id = await takeWrong();
          await change();
          const modelReads = [
            vi.spyOn(fakeModelsApi, 'getAreas'),
            vi.spyOn(fakeModelsApi, 'getModelForQuiz'),
            vi.spyOn(fakeAreaNames, 'getAreaNames'),
          ];
          for (const [who, sees] of [
            [bart, published],
            [alice, true],
            [carol, true],
          ] as const) {
            const res = await get(`/api/results/${id}`, who);
            expect(res.status).toBe(200);
            expect(res.headers['cache-control']).toBe('no-store');
            expectShape('QuizResult', res.body);
            expect(res.body.showsCorrectAnswers).toBe(sees);
            const json = JSON.stringify(res.body);
            expect(json).not.toMatch(OTHERS);
            // ASM-071: the own answer is named for every reader, once
            expect(itemOf(res.body).answerAreaName).toBe(OWN);
            expect(json.split(OWN)).toHaveLength(2);
            if (sees) {
              expect(q6(res.body)).toEqual({ type: 'TEXTURE_CLICK', letter: expect.any(String), areaName: NAME });
              expect(json.split(NAME)).toHaveLength(2);
            } else {
              expect(json).not.toMatch(/JMENO-SPRAVNE|"areaName"|"correctAnswer"/);
            }
          }
          for (const who of [dana, bert]) {
            const res = await get(`/api/results/${id}`, who);
            expect(res.status).toBe(403);
            expect(JSON.stringify(res.body)).not.toMatch(/JMENO|area/i);
          }
          for (const url of ['/api/results', `/api/results/${id}/summary`])
            for (const who of [bart, alice, carol]) {
              const res = await get(url, who);
              expect(res.headers['cache-control']).toBe('no-store');
              expect(JSON.stringify(res.body)).not.toMatch(/JMENO|AreaName|areaName/);
            }
          // The name comes with the result itself: no read of any model, whatever happened to it.
          for (const read of modelReads) expect(read).not.toHaveBeenCalled();
          for (const read of modelReads) read.mockRestore();
        } finally {
          realModels.set('m1', model);
          for (const [k, v] of names) areaNamesByTexture.set(k, v);
        }
      });
    }
  }

  it('a student who chose another area: each name belongs to its own area', async () => {
    publish(true);
    const started = await h
      .http()
      .post('/api/attempts')
      .set(await bart())
      .send({ quizId: 'quiz-1' });
    const chosen = letterFor(started.body, AREAS[1]!.color);
    const submitted = await h
      .http()
      .post(`/api/attempts/${started.body.attemptId}/submit`)
      .set({ ...(await bart()), 'Idempotency-Key': 'key-another-area' })
      .send({ answers: [{ questionId: 'q6', answer: { type: 'TEXTURE_CLICK', letter: chosen } }] });
    expect(submitted.status).toBe(201);
    expect(submitted.headers['cache-control']).toBe('no-store');
    const read = await get(`/api/results/${submitted.body.id}`, bart);
    for (const body of [submitted.body, read.body]) {
      const item = body.items.find((i: { questionId: string }) => i.questionId === 'q6');
      expect(item.outcome).toBe('incorrect');
      expect(item.answer).toEqual({ type: 'TEXTURE_CLICK', letter: chosen });
      expect(item.answerAreaName).toBe(OWN);
      expect(item.correctAnswer).toEqual({ type: 'TEXTURE_CLICK', letter: letterFor(started.body), areaName: NAME });
      expect(JSON.stringify(body)).not.toMatch(OTHERS);
    }
  });

  it('a change of the setting applies to the name at the next reading', async () => {
    publish(false);
    const id = await takeWrong();
    const hidden = /JMENO-SPRAVNE|"areaName"/;
    expect(JSON.stringify((await get(`/api/results/${id}`, bart)).body)).not.toMatch(hidden);
    publish(true);
    expect(q6((await get(`/api/results/${id}`, bart)).body)).toMatchObject({ areaName: NAME });
    publish(false);
    expect(JSON.stringify((await get(`/api/results/${id}`, bart)).body)).not.toMatch(hidden);
  });

  it('a stored result without a name of the area is read with the letter alone', async () => {
    publish(true);
    const id = await takeQuiz();
    await results().updateOne({ _id: id }, { $unset: { 'items.5.textureAreas': '' } });
    const res = await get(`/api/results/${id}`, bart);
    expect(res.status).toBe(200);
    expectShape('QuizResult', res.body);
    expect(q6(res.body)).toEqual({ type: 'TEXTURE_CLICK', letter: expect.any(String) });
    expect(itemOf(res.body)).not.toHaveProperty('answerAreaName');
  });

  it('an attempt never carries the name or the id of an area, with the answers published', async () => {
    publish(true);
    const started = await h
      .http()
      .post('/api/attempts')
      .set(await bart())
      .send({ quizId: 'quiz-1' });
    expect(started.status).toBe(201);
    const id = started.body.attemptId as string;
    const saved = await h
      .http()
      .put(`/api/attempts/${id}/answers/q6`)
      .set(await bart())
      .send({ clientSeq: 1, answer: correctAnswers(started.body)[5]!.answer });
    expect(saved.status).toBe(200);
    const bodies = [
      started.body,
      saved.body,
      (await get(`/api/attempts/${id}`, bart)).body,
      (await get('/api/attempts/state?quizId=quiz-1', bart)).body,
      (await get('/api/attempts?state=in-progress', bart)).body,
    ];
    for (const body of bodies) expect(JSON.stringify(body)).not.toMatch(/JMENO|areaName|area-/);
  });
});

// ------------------------------------------------------------------------------------------------- admin audit (Q4)

describe('the admin reads results with an audit record (Q4, R49, main 30. 11. decision 2)', () => {
  it('carol: one record per detail/summary read and one per list call with foreign results; none for the student or the owner', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    const before = auditLines().length;
    await get(`/api/results/${id}`, bart);
    await get(`/api/results/${id}`, alice);
    await get('/api/results', alice);
    expect(auditLines()).toHaveLength(before);

    expect((await get(`/api/results/${id}`, carol)).status).toBe(200);
    expect((await get(`/api/results/${id}/summary`, carol)).status).toBe(200);
    expect(ids((await get('/api/results?quizId=quiz-1', carol)).body)).toEqual([id]);
    const lines = auditLines().slice(before);
    expect(
      lines.map((l) => [
        l['event.action'],
        l['event.outcome'],
        l['user.id'],
        l['mish.entity.type'],
        l['mish.entity.id'],
      ]),
    ).toEqual([
      ['result.read-others', 'success', 'carol', 'result', id],
      ['result.read-others', 'success', 'carol', 'result', id],
      ['result.read-others', 'success', 'carol', 'result-list', 'quiz-1'],
    ]);
    // without content (AUD-003)
    expect(JSON.stringify(lines)).not.toMatch(/Bart|kanarek|percentage/i);
    // a list with only the admin's own results is not a foreign read
    const n = auditLines().length;
    await get('/api/results?userId=carol', carol);
    expect(auditLines()).toHaveLength(n);
  });
});

describe('the admin who owns the quiz as a teacher (Q4, DEVCR-M3-5 NIT-2)', () => {
  it('Q4: admin + teacher reading results of a quiz they own is not audited; of a foreign quiz it is', async () => {
    const ada = () => h.auth('ada', ['admin', 'teacher']);
    await ownerEvent('quiz-1', 'ada', 1);
    h.quizzes.put('quiz-2');
    await ownerEvent('quiz-2', 'alice', 1);
    const own = await takeQuiz('quiz-1');
    const foreign = await takeQuiz('quiz-2');
    const before = auditLines().length;
    expect((await get(`/api/results/${own}`, ada)).status).toBe(200);
    expect((await get(`/api/results/${own}/summary`, ada)).status).toBe(200);
    expect(ids((await get('/api/results?quizId=quiz-1', ada)).body)).toEqual([own]);
    expect(auditLines()).toHaveLength(before);
    expect((await get(`/api/results/${foreign}`, ada)).status).toBe(200);
    expect(ids((await get('/api/results?quizId=quiz-2', ada)).body)).toEqual([foreign]);
    expect(
      auditLines()
        .slice(before)
        .map((l) => [l['user.id'], l['mish.entity.type'], l['mish.entity.id']]),
    ).toEqual([
      ['ada', 'result', foreign],
      ['ada', 'result-list', 'quiz-2'],
    ]);
  });
});

describe('the erasure port (#110, R49, DEVCR-M3-5 NIT-3)', () => {
  it('R49: AssessmentPublicApi.erase is exported for the erasure operation and refuses loudly until #110 (M4)', async () => {
    const api = h.app.get(AssessmentPublicApi, { strict: false });
    expect(api).toBeInstanceOf(AssessmentPublicApi);
    await expect(api.erase('bart')).rejects.toThrow(/not implemented before #110/);
  });
});

// ----------------------------------------------------------------------------------- AN-032: areas only where R47 shows

describe('AssessmentPublicApi.passedResults (ASM-075): an own result judged by the limit of its attempt', () => {
  it('passes on the limit, fails above the quiz it was changed to, and says nothing of another user', async () => {
    const api = () => h.app.get(AssessmentPublicApi, { strict: false });
    const principal = (sub: string) => ({ sub, roles: new Set(['student' as const]) });
    await takeQuiz('quiz-1');
    const pick = [{ quizId: 'quiz-1', attempt: 1 }];
    const stored = (await results().findOne({ quizId: 'quiz-1' }))!;
    expect(stored.passPercent).toBe(60);
    expect([...(await api().passedResults(principal('bart'), pick))]).toEqual([
      ['quiz-1', { passed: true, passPercent: 60 }],
    ]);
    await results().updateOne({ _id: stored._id }, { $set: { totalScore: 92, maxScore: 100, passPercent: 95 } });
    expect([...(await api().passedResults(principal('bart'), pick))]).toEqual([
      ['quiz-1', { passed: false, passPercent: 95 }],
    ]);
    expect([...(await api().passedResults(principal('bert'), pick))]).toEqual([]);
  });
});

describe('AssessmentPublicApi.revealedTextureQuestions (AN-032, S8): the texture questions of an own result, only where it may show the key', () => {
  const api = () => h.app.get(AssessmentPublicApi, { strict: false });
  const principal = (sub: string) => ({ sub, roles: new Set(['student' as const]) });

  it('AN-032: a quiz that shows correct answers gives its texture question with model and texture, nothing else', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: true }) });
    await takeQuiz('quiz-1', bart, 1);
    const got = await api().revealedTextureQuestions(principal('bart'), [{ quizId: 'quiz-1', attempt: 1 }]);
    expect(got.get('quiz-1')).toEqual([{ questionId: 'q6', modelId: 'm1', textureId: 't1' }]);
    expect(JSON.stringify([...got])).not.toMatch(/#ca1a1a|kanarek/i);
  });

  it('AN-032 (R47): a quiz without correct answers gives nothing, not even an empty entry that says "there was a texture"', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: false }) });
    await takeQuiz('quiz-1', bart, 1);
    const got = await api().revealedTextureQuestions(principal('bart'), [{ quizId: 'quiz-1', attempt: 1 }]);
    expect([...got]).toEqual([]);
  });

  it('AN-032 (R47, display time): the setting now decides, as for the result itself; for a deleted quiz the attempt snapshot', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: false }) });
    await takeQuiz('quiz-1', bart, 1);
    const pick = [{ quizId: 'quiz-1', attempt: 1 }];
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: true });
    expect([...(await api().revealedTextureQuestions(principal('bart'), pick)).keys()]).toEqual(['quiz-1']);
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: false });
    expect([...(await api().revealedTextureQuestions(principal('bart'), pick)).keys()]).toEqual([]);
    h.quizzes.quizzes.get('quiz-1')!.deleted = true; // the snapshot at the start said: not shown
    expect([...(await api().revealedTextureQuestions(principal('bart'), pick)).keys()]).toEqual([]);
  });

  it("AN-030: only the caller's own result is read: another student's attempt number gives nothing, even to the quiz owner", async () => {
    // alice owns the quiz, so the result's own facts would let her see the key of ANY result of it (R49): the query must
    // never reach bart's result in the first place.
    await ownerEvent('quiz-1', 'alice', 1);
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: false }) });
    await takeQuiz('quiz-1', bart, 1);
    const pick = [{ quizId: 'quiz-1', attempt: 1 }];
    const owner = { sub: 'alice', roles: new Set(['teacher' as const]) };
    expect([...(await api().revealedTextureQuestions(owner, pick))]).toEqual([]);
    expect([...(await api().revealedTextureQuestions(principal('bert'), pick))]).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ filters (R46, #91)

describe('filters and sorting (R46, ASM-059, #91)', () => {
  it('ASM-059: chapterId and latestPerQuiz=true return one own latest result per quiz of the chapter', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ chapterId: 'ch-2' }) });
    const r1 = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const r2 = await takeQuiz('quiz-1', bart, 3);
    h.clock.advance(60_000);
    const r3 = await takeQuiz('quiz-2', bart, 6);
    await takeQuiz('quiz-1', bert, 6);
    expect(ids((await get('/api/results?chapterId=ch-1&latestPerQuiz=true', bart)).body)).toEqual([r2]);
    const latest = (await get('/api/results?latestPerQuiz=true', bart)).body;
    expect(ids(latest).sort()).toEqual([r2, r3].sort());
    expect(latest.total).toBe(2);
    expect(ids((await get('/api/results?chapterId=ch-1', bart)).body)).toEqual([r2, r1]);
    // latestPerQuiz never returns someone else's results, not even to the admin
    expect(ids((await get('/api/results?latestPerQuiz=true', carol)).body)).toEqual([]);
  });

  it('#91: sort by percentage and by student; quizId, userId, name and date filters; paging with total', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const low = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const high = await takeQuiz('quiz-1', bert, 6);
    const byScore = (await get('/api/results?sortBy=percentage&sortDir=asc', alice)).body;
    expect(ids(byScore)).toEqual([low, high]);
    expect(ids((await get('/api/results?sortBy=userName&sortDir=desc', alice)).body)).toEqual([high, low]);
    expect(ids((await get('/api/results?userId=bert', alice)).body)).toEqual([high]);
    expect(ids((await get('/api/results?name=MOZKU', alice)).body)).toHaveLength(2);
    expect(ids((await get('/api/results?name=jiný', alice)).body)).toEqual([]);
    expect(ids((await get('/api/results?createdFrom=2026-01-15T10:00:30Z', alice)).body)).toEqual([high]);
    const page = (await get('/api/results?size=1&page=1', alice)).body;
    expect(page).toMatchObject({ total: 2, page: 1 });
    expect(ids(page)).toEqual([low]);
    expect((await get('/api/results?sortBy=answers', alice)).status).toBe(400);
    expect((await get('/api/results?name=%00', alice)).status).toBe(400);
  });

  it('#733: name finds the quiz name without diacritics, any case and spacing, literally; equal keys page steadily', async () => {
    const names = ['Srdeční  komora (A+B)*', 'Šrám', 'sram', 'SRAM', 'Cévy', 'Čelo', 'Dáseň'];
    const taken: string[] = [];
    for (const [i, name] of names.entries()) {
      h.quizzes.put(`quiz-${i}`, { quiz: fullQuiz({ name }) });
      await ownerEvent(`quiz-${i}`, 'alice', 1);
      taken.push(await takeQuiz(`quiz-${i}`, bart, 1));
    }
    const [searched, a, b, c, cevy, celo, dasen] = taken as [string, ...string[]];
    const found = async (query: Record<string, string>) => {
      const res = await h
        .http()
        .get('/api/results')
        .query(query)
        .set(await alice());
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('nameKey');
      return ids(res.body);
    };
    for (const q of HITS) expect(await found({ name: q }), q).toEqual([searched]);
    for (const q of MISSES) expect(await found({ name: q }), q).toEqual([]);
    for (const q of EMPTY_AFTER_FOLDING) expect(await found({ name: q }), q).toHaveLength(names.length);

    const ties = [a!, b!, c!].sort();
    const ascending = [celo, cevy, dasen, ...ties, searched];
    for (const sortDir of ['asc', 'desc']) {
      const paged: string[] = [];
      for (let page = 0; page < names.length; page++)
        paged.push(...(await found({ sortBy: 'name', sortDir, size: '1', page: String(page) })));
      expect(sortDir === 'asc' ? paged : [...paged].reverse()).toEqual(ascending);
    }
  });

  it('#733: sortBy=userName orders the students without regard to diacritics and case', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const subs = AUTHORS.map((_, i) => `student-${i}`);
    for (const [i, sub] of subs.entries()) NAMES.set(sub, AUTHORS[i]!);
    try {
      for (const sub of subs) await takeQuiz('quiz-1', () => h.auth(sub, ['student']), 1);
      for (const query of ['sortDir=asc', 'sortDir=desc']) {
        const body = (await get(`/api/results?sortBy=userName&${query}`, alice)).body;
        expect(JSON.stringify(body)).not.toContain('userNameKey');
        const names = (body.elements as { userName: string }[]).map((e) => e.userName);
        expect(query === 'sortDir=asc' ? names : names.reverse()).toEqual(AUTHORS_ASCENDING);
      }
    } finally {
      for (const sub of subs) NAMES.delete(sub);
    }
  });

  it('SRC-021 (#253): repeated quizId, chapterId and userId are an OR within the filter; access still applies; at most 20', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ chapterId: 'ch-2' }) });
    await ownerEvent('quiz-1', 'alice', 1);
    await ownerEvent('quiz-2', 'alice', 1);
    const a = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const b = await takeQuiz('quiz-2', bart, 3);
    h.clock.advance(60_000);
    const c = await takeQuiz('quiz-1', bert, 6);
    const sorted = (q: string, who = alice) => get(`/api/results?sortBy=created&sortDir=asc&${q}`, who);
    expect(ids((await sorted('quizId=quiz-1&quizId=quiz-2')).body)).toEqual([a, b, c]);
    expect(ids((await sorted('chapterId=ch-1&chapterId=ch-2&userId=bart')).body)).toEqual([a, b]);
    expect(ids((await sorted('userId=bart&userId=bert&quizId=quiz-1')).body)).toEqual([a, c]);
    // A student asking for someone else's results among their own still sees only their own (a filter, R49).
    expect(ids((await sorted('userId=bart&userId=bert', bart)).body)).toEqual([a, b]);
    const refused = await sorted(Array.from({ length: 21 }, (_, i) => `userId=u${i}`).join('&'));
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0]).toMatchObject({ parameter: 'userId' });
  });
});

// ----------------------------------------------------------------------------------- learnersOnly (#395, ASM-060)

describe('learnersOnly: results of students only (#395, ASM-060, AN-012)', () => {
  const learners = (who: () => Promise<Record<string, string>>, q = '') =>
    get(`/api/results?learnersOnly=true&sortBy=created&sortDir=desc${q}`, who);

  it("ASM-060 (#395): a quiz only staff tried is not listed; a student's submission brings it in", async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const staff = [await takeQuiz('quiz-1', alice, 0)];
    h.clock.advance(60_000);
    staff.push(await takeQuiz('quiz-1', dana, 1));
    h.clock.advance(60_000);
    staff.push(await takeQuiz('quiz-1', carol, 2));
    h.clock.advance(60_000);
    staff.push(await takeQuiz('quiz-1', () => h.auth('tina', ['student', 'teacher']), 3));
    // Without the filter the owner still lists every trial (the list itself is unchanged by #383).
    expect((await get('/api/results?quizId=quiz-1', alice)).body.total).toBe(4);
    const none = (await learners(alice)).body;
    expect(none).toMatchObject({ total: 0, elements: [] });
    h.clock.advance(60_000);
    const student = await takeQuiz('quiz-1', bart, 6);
    const one = (await learners(alice)).body;
    expect(ids(one)).toEqual([student]);
    expect(one.total).toBe(1);
    expect(JSON.stringify(one)).not.toContain('learner');
    expectShape('QuickQuizResultPage', one);
    // false or absent: the list as before.
    expect((await get('/api/results?learnersOnly=false', alice)).body.total).toBe(5);
    expect((await get('/api/results?learnersOnly=yes', alice)).status).toBe(400);
  });

  it('ASM-060 (#395): a mixed quiz lists only its students, with the other filters and the paging total', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ chapterId: 'ch-2' }) });
    await ownerEvent('quiz-1', 'alice', 1);
    await ownerEvent('quiz-2', 'alice', 1);
    const a = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    await takeQuiz('quiz-2', dana, 2);
    h.clock.advance(60_000);
    const b = await takeQuiz('quiz-2', bert, 3);
    h.clock.advance(60_000);
    await takeQuiz('quiz-1', carol, 4);
    expect(ids((await learners(alice)).body)).toEqual([b, a]);
    expect(ids((await learners(alice, '&quizId=quiz-2')).body)).toEqual([b]);
    const page = (await learners(alice, '&size=1&page=1')).body;
    expect(page).toMatchObject({ total: 2, page: 1 });
    expect(ids(page)).toEqual([a]);
  });

  it('R49 (#395): the filter only narrows – no one sees a result their access does not already give', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ chapterId: 'ch-2' }) });
    await ownerEvent('quiz-1', 'alice', 1);
    await ownerEvent('quiz-2', 'dana', 1);
    const a = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const b = await takeQuiz('quiz-2', bert, 3);
    h.clock.advance(60_000);
    await takeQuiz('quiz-1', dana, 2);
    // Each teacher: the students of their own quizzes only; dana's own trial of alice's quiz is staff.
    expect(ids((await learners(alice)).body)).toEqual([a]);
    expect(ids((await learners(dana)).body)).toEqual([b]);
    // A student: their own results only, never another student's.
    expect(ids((await learners(bart)).body)).toEqual([a]);
    expect(ids((await learners(bart, '&userId=bert')).body)).toEqual([]);
    // latestPerQuiz stays the caller's own (R46): a teacher's own trials are not a student's.
    expect(ids((await learners(dana, '&latestPerQuiz=true')).body)).toEqual([]);
    expect(ids((await learners(bert, '&latestPerQuiz=true')).body)).toEqual([b]);
    // The admin reads every result anyway (Q4): the students' ones, audited as before.
    expect(ids((await learners(carol)).body)).toEqual([b, a]);
  });
});

// ----------------------------------------------------------------------------------------------- overview (ASM-060)

describe('overview (ASM-060, #56)', () => {
  it('ASM-060: counted from results for the owner and the admin; unknown quiz 404', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await takeQuiz('quiz-1', bart, 6);
    await takeQuiz('quiz-1', bert, 1);
    const o = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    expect(o).toMatchObject({ quizId: 'quiz-1', quizName: 'Kvíz o mozku', attemptCount: 2, studentCount: 2 });
    expect(o.averagePercentage).toBeCloseTo((100 + (2 / 27) * 100) / 2, 6);
    expect(o.questions[0]).toMatchObject({ questionId: 'q1', resultCount: 2, correctShare: 1, unansweredShare: 0 });
    expect(o.questions[1]).toMatchObject({ questionId: 'q2', correctShare: 0.5, unansweredShare: 0.5 });
    expectShape('QuizResultsOverview', o);
    expect(JSON.stringify(o)).not.toMatch(/kanarek|Bart/i);
    expect((await get('/api/results/overview?quizId=quiz-1', carol)).status).toBe(200);
    expect((await get('/api/results/overview?quizId=nobody-knows', carol)).status).toBe(404);
    expect((await get('/api/results/overview', carol)).status).toBe(400);
  });

  it('ASM-060: the limit of the stored result decides the band of the number it shows', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await takeQuiz('quiz-1', bart, 1);
    await results().updateMany({}, { $set: { percentage: 59.6, passPercent: 50 } });
    const o = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    expect(o.distribution[6]).toMatchObject({ fromPercent: 60, count: 1 });
  });

  it("ASM-060 (#383): only students count – the owner's, an admin's and a student-teacher's trial attempts are left out", async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await takeQuiz('quiz-1', bart, 6);
    const own = await takeQuiz('quiz-1', alice, 0);
    await takeQuiz('quiz-1', carol, 1);
    // AN-012's predicate: a student who is also a teacher is staff.
    await takeQuiz('quiz-1', () => h.auth('tina', ['student', 'teacher']), 2);
    const o = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    expect(o).toMatchObject({ attemptCount: 1, studentCount: 1, averagePercentage: 100 });
    expect(o.distribution.map((d: { count: number }) => d.count)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(o.questions[0]).toMatchObject({ questionId: 'q1', resultCount: 1, correctShare: 1 });
    expectShape('QuizResultsOverview', o);
    // The stored fact, never part of a response.
    expect(await results().countDocuments({ learner: true })).toBe(1);
    expect(await results().countDocuments({ learner: false })).toBe(3);
    // Unchanged: the staff member still has the result (result page, "Moje výsledky"), the owner's list still lists all.
    const mine = await get(`/api/results/${own}`, alice);
    expect(mine.status).toBe(200);
    expect(mine.body).not.toHaveProperty('learner');
    expect(ids((await get('/api/results?latestPerQuiz=true', alice)).body)).toEqual([own]);
    const list = (await get('/api/results?quizId=quiz-1', alice)).body;
    expect(list.total).toBe(4);
    expect(JSON.stringify(list)).not.toContain('learner');
  });

  it('ASM-060 (#383): the role at the start of the attempt decides, not the current one', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    // tom starts as a student and is also a teacher by the time he submits; ted starts as a teacher and submits as
    // a student only. The token at the submission changes nothing: the mark of the start goes to the result.
    await takeQuiz(
      'quiz-1',
      () => h.auth('tom', ['student']),
      6,
      () => h.auth('tom', ['student', 'teacher']),
    );
    await takeQuiz(
      'quiz-1',
      () => h.auth('ted', ['teacher']),
      0,
      () => h.auth('ted', ['student']),
    );
    expect((await results().find({}).toArray()).map((r) => [r.userId, r.learner]).sort()).toEqual([
      ['ted', false],
      ['tom', true],
    ]);
    const o = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    // tom's attempt counts, ted's teacher trial stays out.
    expect(o).toMatchObject({ attemptCount: 1, studentCount: 1, averagePercentage: 100 });
  });
});

// -------------------------------------------------------------------------------- question analysis (AN-020…AN-025)

describe('overview after a question was changed (#1059, ASM-080)', () => {
  it('over HTTP: the old answers stay with the old wording, the current one first; the contract holds', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await takeQuiz();
    const quiz = fullQuiz();
    const [first, ...rest] = quiz.questions;
    h.quizzes.put('quiz-1', { quiz: { ...quiz, questions: [{ ...first!, questionText: 'Jedna, jinak' }, ...rest] } });
    await takeQuiz('quiz-1', bert, 0);
    const o = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    expectShape('QuizResultsOverview', o);
    expect(o.questions.filter((x: { questionId: string }) => x.questionId === 'q1')).toMatchObject([
      { questionText: 'Jedna, jinak', earlierWording: false, resultCount: 1, correctShare: 0 },
      { questionText: 'Jedna', earlierWording: true, resultCount: 1, correctShare: 1 },
    ]);
  });
});

describe('question analysis in the overview (AN-020…AN-025, R75 1)', () => {
  const GREEN = '#00ff00';
  const GONE = '#123456';
  const LETTERS = [
    { letter: 'A', color: AREA },
    { letter: 'B', color: GREEN },
    { letter: 'C', color: GONE },
  ];
  // GradedItem.textureAreas (server only): the area of each letter in the attempt's own model version (MOD-033).
  const AREAS: Record<string, { areaId: string; name: string }> = {
    A: { areaId: 'area-lalok', name: 'Lalok' },
    B: { areaId: 'area-krk', name: 'Krk' },
    C: { areaId: 'area-stara', name: 'Stará oblast' },
  };
  const model = { modelId: 'm1', textureId: 't1', fileId: 'f1', version: 3, textures: [] };
  type Outcome = 'correct' | 'incorrect' | 'unanswered';
  const item = (
    questionId: string,
    type: string,
    outcome: Outcome,
    answer: unknown,
    correctAnswer: unknown,
    q = {},
  ) => ({
    questionId,
    outcome,
    points: outcome === 'correct' ? 1 : 0,
    maxPoints: 1,
    question: { questionId, number: 1, type, questionText: `Text ${questionId}`, points: 1, ...q },
    answer,
    correctAnswer,
  });
  const choice = (outcome: Outcome, pick: string | null) =>
    item(
      'qc',
      'SINGLE_CHOICE',
      outcome,
      pick === null ? null : { type: 'SINGLE_CHOICE', itemId: pick },
      { type: 'SINGLE_CHOICE', itemId: 'ok' },
      { options: [] },
    );
  const multi = (outcome: Outcome, picks: string[]) =>
    item(
      'qm',
      'MULTIPLE_CHOICE',
      outcome,
      { type: 'MULTIPLE_CHOICE', itemIds: picks },
      { type: 'MULTIPLE_CHOICE', itemIds: ['m1', 'm2'] },
      { options: [] },
    );
  const typed = (text: string | null) =>
    item(
      'qo',
      'OPEN_TEXT',
      text === null ? 'unanswered' : 'incorrect',
      text === null ? null : { type: 'OPEN_TEXT', text },
      { type: 'OPEN_TEXT', acceptableAnswers: [`${K}-right`], exactMatch: false },
    );
  const click = (letter: string | null, areas = AREAS) => ({
    ...item(
      'qt',
      'TEXTURE_CLICK',
      letter === null ? 'unanswered' : letter === 'A' ? 'correct' : 'incorrect',
      letter === null ? null : { type: 'TEXTURE_CLICK', letter },
      { type: 'TEXTURE_CLICK', letter: 'A' },
      { model, letters: LETTERS },
    ),
    textureAreas: { chosen: letter === null ? null : areas[letter]!, correct: areas['A']! },
  });
  let n = 0;
  async function seed(
    userId: string,
    percentage: number,
    items: unknown[],
    o: {
      completion?: 'submitted' | 'expired';
      attemptNumber?: number;
      at?: string;
      quizId?: string;
      learner?: boolean | null;
    } = {},
  ) {
    n += 1;
    await results().insertOne({
      _id: `res-${n}`,
      quizId: o.quizId ?? 'quiz-1',
      attemptId: `att-${n}`,
      attemptNumber: o.attemptNumber ?? 1,
      userId,
      userName: `Jméno ${userId}`,
      name: 'Kvíz o mozku',
      chapterId: 'ch-1',
      chapterName: 'Mozek',
      completion: o.completion ?? 'submitted',
      maxScore: 3,
      totalScore: 0,
      percentage,
      showCorrectAnswers: false,
      items,
      created: new Date(o.at ?? `2026-01-15T10:${String(n % 60).padStart(2, '0')}:00.000Z`),
      // null = a result without the field (none is written since #383, D8: none exists): it counts as staff.
      ...(o.learner === null ? {} : { learner: o.learner ?? true }),
    } as unknown as ResultDocument);
  }
  const overview = async (who = alice) => (await get('/api/results/overview?quizId=quiz-1', who)).body;
  const q = (o: { questions: Record<string, any>[] }, id: string) => o.questions.find((x) => x.questionId === id)!; // eslint-disable-line @typescript-eslint/no-explicit-any

  /** 10 students, best first: s0 … s9 (percentage 100, 90, …, 10). The upper group (3) is s0–s2, the lower s7–s9. */
  async function tenStudents() {
    for (let i = 0; i < 10; i++) {
      const upper = i < 3;
      const lower = i >= 7;
      await seed(`s${i}`, 100 - i * 10, [
        choice(upper ? 'correct' : 'incorrect', upper ? 'ok' : i % 2 === 0 ? 'w1' : 'w2'),
        typed(i === 3 || i === 4 ? 'Lebka ' : i === 5 ? 'jediný' : i === 6 ? `${K} sám` : null),
        click(lower ? 'C' : upper ? 'A' : 'B'),
        // MULTIPLE_CHOICE: the key (m1, m2) is read server side; a pick of the correct ids is never a "wrong answer".
        i < 5 ? multi('incorrect', ['m1', 'x1']) : multi('correct', ['m1', 'm2']),
      ]);
    }
  }
  const SAVED = new Map(areaNamesByTexture);
  beforeEach(async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    areaNamesByTexture.clear();
    for (const [k, v] of SAVED) areaNamesByTexture.set(k, v);
  });

  it('AN-020…AN-023: discrimination, wrong answers, normalised text from 2 students, confusion matrix with names; contract shape', async () => {
    await tenStudents();
    const o = await overview();
    expectShape('QuizResultsOverview', o);
    expect(o.analysisBasis).toBe('first-attempt');
    // AN-020: n = 10, group 3: upper all correct on qc, lower none -> 1; s0–s2 vs s7–s9 on texture: 3/3 vs 0/3.
    expect(q(o, 'qc')).toMatchObject({ discrimination: 1, timedOutShare: 0, areaConfusion: null });
    expect(q(o, 'qt').discrimination).toBe(1);
    // AN-022: choice: wrong option ids only, most frequent first (w1: s4 s6 s8 = 3, w2: s3 s5 s7 s9 = 4 -> w2 first).
    expect(q(o, 'qc').wrongAnswers).toEqual([
      { kind: 'item', itemId: 'w2', count: 4 },
      { kind: 'item', itemId: 'w1', count: 3 },
    ]);
    expect(q(o, 'qm').wrongAnswers).toEqual([{ kind: 'item', itemId: 'x1', count: 5 }]);
    // Open text: "Lebka " twice -> shown normalised; the single texts (one student each) never.
    expect(q(o, 'qo').wrongAnswers).toEqual([{ kind: 'text', text: 'lebka', count: 2 }]);
    expect(JSON.stringify(o)).not.toMatch(/jediný|sám|right/);
    // AN-023: s0–s2 chose A (correct pick counts too), s3–s6 B, s7–s9 C; by area id, ties by id (AN-065).
    expect(q(o, 'qt').areaConfusion).toEqual([
      { chosenAreaId: 'area-krk', areaName: 'Krk', count: 4 },
      { chosenAreaId: 'area-lalok', areaName: 'Lalok', count: 3 },
      { chosenAreaId: 'area-stara', areaName: 'Stará oblast', count: 3 },
    ]);
    // R50: no colour of the letters leaks into the matrix
    expect(JSON.stringify(q(o, 'qt').areaConfusion)).not.toMatch(/#[0-9a-f]{6}/);
  });

  it('MOD-033: the names come from the results (their own model version), not from the current model', async () => {
    await tenStudents();
    // The current model knows none of these areas any more: the matrix still names them as the attempts did.
    areaNamesByTexture.clear();
    const o = await overview();
    expect((q(o, 'qt').areaConfusion as { areaName: unknown }[]).map((a) => a.areaName)).toEqual([
      'Krk',
      'Lalok',
      'Stará oblast',
    ]);
  });

  it('AN-065: a recoloured and renamed area (same id, other letters and colours) stays one row, named as the newest', async () => {
    for (let i = 0; i < 5; i++) await seed(`s${i}`, 50, [click('B')], { at: `2026-01-15T10:0${i}:00.000Z` });
    // version 2 of the model: the same area id under another letter, colour and name
    const v2 = { ...AREAS, C: { areaId: 'area-krk', name: 'Krk (nový)' } };
    for (let i = 5; i < 7; i++) await seed(`s${i}`, 50, [click('C', v2)], { at: `2026-01-16T10:0${i}:00.000Z` });
    const o = await overview();
    expect(q(o, 'qt').areaConfusion).toEqual([{ chosenAreaId: 'area-krk', areaName: 'Krk (nový)', count: 7 }]);
  });

  it('AN-024: the analysis counts the first attempt of each student, the overview counts and average stay from all', async () => {
    for (let i = 0; i < 10; i++)
      await seed(`s${i}`, 100 - i * 10, [choice(i < 3 ? 'correct' : 'incorrect', i < 3 ? 'ok' : 'w1')]);
    // s9 (lowest first attempt) retries later and gets everything right: the second attempt must not change anything.
    await seed('s9', 100, [choice('correct', 'ok')], { attemptNumber: 2, at: '2026-01-16T10:00:00.000Z' });
    const o = await overview();
    expect(o).toMatchObject({ attemptCount: 11, studentCount: 10 });
    expect(q(o, 'qc')).toMatchObject({ resultCount: 11, discrimination: 1 });
    expect(q(o, 'qc').wrongAnswers).toEqual([{ kind: 'item', itemId: 'w1', count: 7 }]);
  });

  it('AN-024: success and unanswered of the analysis come from the first attempts where a later answer differs', async () => {
    await seed('s0', 0, [choice('incorrect', 'w1'), typed(null)]);
    await seed('s1', 100, [choice('correct', 'ok'), typed('x')]);
    // Both repeat: the better answers count in the overview's own shares only.
    await seed('s0', 100, [choice('correct', 'ok'), typed('x')], { attemptNumber: 2, at: '2026-01-16T10:00:00.000Z' });
    await seed('s1', 100, [choice('correct', 'ok'), typed('x')], { attemptNumber: 2, at: '2026-01-16T10:01:00.000Z' });
    const o = await overview();
    expectShape('QuizResultsOverview', o);
    expect(q(o, 'qc')).toMatchObject({ correctShare: 0.75, firstCorrectShare: 0.5, firstUnansweredShare: 0 });
    expect(q(o, 'qo')).toMatchObject({ unansweredShare: 0.25, firstCorrectShare: 0, firstUnansweredShare: 0.5 });
    // Two students: the two shares are all that is new, the details stay withheld (AN-020, AN-022, AN-023).
    expect(q(o, 'qc')).toMatchObject({ discrimination: null, wrongAnswers: [] });
    expect(q(o, 'qo').wrongAnswers).toEqual([]);
  });

  it('AN-024: the shares of a question are over the first attempts that contain it, not over all students', async () => {
    await seed('s0', 50, [typed('x'), choice('correct', 'ok')]);
    await seed('s1', 50, [typed('x'), choice('unanswered', null)]);
    await seed('s2', 50, [typed('x')]);
    await seed('s3', 50, [typed('x')]);
    const o = await overview();
    expect(o.studentCount).toBe(4);
    expect(q(o, 'qc')).toMatchObject({ firstCorrectShare: 0.5, firstUnansweredShare: 0.5 });
  });

  it('AN-021: timed-out share = expired first results with the question unanswered; given even for 4 students', async () => {
    await seed('a1', 50, [choice('unanswered', null)], { completion: 'expired' });
    await seed('a2', 60, [choice('correct', 'ok')], { completion: 'expired' });
    await seed('a3', 70, [choice('unanswered', null)]);
    await seed('a4', 80, [choice('correct', 'ok')]);
    const o = await overview();
    expect(q(o, 'qc')).toMatchObject({ timedOutShare: 0.25, discrimination: null });
  });

  it('AN-022/AN-023 (main 2. 12.): with fewer than 5 first attempts no wrong-answer or matrix detail, from 5 on there is', async () => {
    const seedMany = async (count: number) => {
      await results().deleteMany({});
      for (let i = 0; i < count; i++)
        await seed(`s${i}`, 90 - i, [typed('Lebka'), click('B'), choice('incorrect', 'w1')]);
    };
    await seedMany(4);
    let o = await overview();
    expect(q(o, 'qo').wrongAnswers).toEqual([]);
    expect(q(o, 'qc').wrongAnswers).toEqual([]);
    expect(q(o, 'qt').areaConfusion).toEqual([]);
    await seedMany(5);
    o = await overview();
    expect(q(o, 'qo').wrongAnswers).toEqual([{ kind: 'text', text: 'lebka', count: 5 }]);
    expect(q(o, 'qc').wrongAnswers).toEqual([{ kind: 'item', itemId: 'w1', count: 5 }]);
    expect(q(o, 'qt').areaConfusion).toEqual([{ chosenAreaId: 'area-krk', areaName: 'Krk', count: 5 }]);
  });

  it('AN-022/AN-023 (#383): staff first attempts never reach the 5-student threshold; a result without the mark is out', async () => {
    for (let i = 0; i < 4; i++) await seed(`s${i}`, 90 - i, [typed('Lebka'), click('B'), choice('incorrect', 'w1')]);
    await seed('alice', 10, [typed('Lebka'), click('B'), choice('incorrect', 'w1')], { learner: false });
    await seed('carol', 20, [typed('Lebka'), click('B'), choice('incorrect', 'w1')], { learner: false });
    await seed('old', 30, [typed('Lebka'), click('B'), choice('incorrect', 'w1')], { learner: null });
    let o = await overview();
    expect(o).toMatchObject({ attemptCount: 4, studentCount: 4 });
    expect(q(o, 'qc')).toMatchObject({ resultCount: 4, timedOutShare: 0, discrimination: null, wrongAnswers: [] });
    expect(q(o, 'qo').wrongAnswers).toEqual([]);
    expect(q(o, 'qt').areaConfusion).toEqual([]);
    await seed('s4', 85, [typed('Lebka'), click('B'), choice('incorrect', 'w1')]);
    o = await overview();
    expect(q(o, 'qc').wrongAnswers).toEqual([{ kind: 'item', itemId: 'w1', count: 5 }]);
    expect(q(o, 'qt').areaConfusion).toEqual([{ chosenAreaId: 'area-krk', areaName: 'Krk', count: 5 }]);
  });

  it("AN-020 (#383): 9 students and a teacher's and an admin's trial are not 10 – discrimination stays null", async () => {
    for (let i = 0; i < 9; i++) await seed(`s${i}`, 100 - i * 10, [choice(i < 3 ? 'correct' : 'incorrect', 'w1')]);
    await seed('alice', 0, [choice('incorrect', 'w1')], { learner: false });
    await seed('carol', 5, [choice('incorrect', 'w1')], { learner: false });
    const o = await overview();
    expect(o).toMatchObject({ attemptCount: 9, studentCount: 9 });
    expect(q(o, 'qc').discrimination).toBeNull();
    await seed('s9', 5, [choice('incorrect', 'w1')]);
    expect(q(await overview(), 'qc').discrimination).toBe(1);
  });

  it("AN-021/AN-024 (#383): a staff first attempt is no student's first attempt: not in the timed-out share, its question not listed", async () => {
    // A question only a staff attempt contains is not listed at all; the timed-out share is over students only.
    await seed('a1', 50, [choice('unanswered', null)], { completion: 'expired' });
    await seed('a2', 60, [choice('correct', 'ok')]);
    await seed('alice', 0, [choice('unanswered', null), typed('x')], { completion: 'expired', learner: false });
    const o = await overview();
    expect(o.questions.map((x: { questionId: string }) => x.questionId)).toEqual(['qc']);
    expect(q(o, 'qc')).toMatchObject({
      resultCount: 2,
      timedOutShare: 0.5,
      firstCorrectShare: 0.5,
      firstUnansweredShare: 0.5,
    });
  });

  it('AN-024: a question only later attempts have is listed without analysis fields (no first attempt contains it)', async () => {
    await seed('s0', 50, [choice('correct', 'ok')]);
    await seed('s0', 60, [choice('correct', 'ok'), typed('x')], { attemptNumber: 2, at: '2026-01-16T10:00:00.000Z' });
    const o = await overview();
    expectShape('QuizResultsOverview', o);
    expect(q(o, 'qo')).not.toHaveProperty('discrimination');
    expect(q(o, 'qo')).not.toHaveProperty('wrongAnswers');
    expect(q(o, 'qo')).not.toHaveProperty('firstCorrectShare');
    expect(q(o, 'qo')).not.toHaveProperty('firstUnansweredShare');
    expect(q(o, 'qc')).toHaveProperty('timedOutShare');
  });

  it('S7/R77: nothing identifying and no answer key in the response, nothing from free text in the log', async () => {
    await tenStudents();
    const raw = JSON.stringify(await overview());
    for (const forbidden of ['s0', 'Jméno', 'att-', 'res-', 'acceptableAnswers', 'correctAnswer', `${K}-right`]) {
      expect(raw, forbidden).not.toContain(forbidden);
    }
    expect(h.log.raw()).not.toMatch(/lebka|jediný|sám/i);
  });

  it('AN-025: same permissions as the overview: owner and admin 200, other teacher 403, student 403, unknown quiz 404', async () => {
    await tenStudents();
    expect((await get('/api/results/overview?quizId=quiz-1', alice)).status).toBe(200);
    expect((await get('/api/results/overview?quizId=quiz-1', carol)).status).toBe(200);
    const foreign = await get('/api/results/overview?quizId=quiz-1', dana);
    expect(foreign.status).toBe(403);
    expect(JSON.stringify(foreign.body)).not.toMatch(/discrimination|wrongAnswers|areaConfusion|lebka/);
    const student = await get('/api/results/overview?quizId=quiz-1', bart);
    expect(student.status).toBe(403);
    expect(student.body.code).toBe('ROLE_REQUIRED');
    expect((await get('/api/results/overview?quizId=nobody-knows', alice)).status).toBe(404);
  });

  /** `students` results of `questions` questions each (choice, open text and texture), one per student. */
  const perfDocs = (students: number, questions = 50) =>
    Array.from({ length: students }, (_, s) => {
      n += 1;
      const items = Array.from({ length: questions }, (_, k) =>
        k % 5 === 4
          ? { ...click(['A', 'B', 'C'][(s + k) % 3]!), questionId: `p${k}` }
          : k % 5 === 3
            ? { ...typed(`odpověď ${(s + k) % 7}`), questionId: `p${k}` }
            : { ...choice((s + k) % 3 === 0 ? 'correct' : 'incorrect', `w${(s * k) % 4}`), questionId: `p${k}` },
      );
      return {
        _id: `perf-${n}`,
        quizId: 'quiz-1',
        attemptId: `perf-att-${n}`,
        attemptNumber: 1,
        userId: `u${s}`,
        userName: null,
        name: 'Kvíz o mozku',
        chapterId: 'ch-1',
        chapterName: 'Mozek',
        completion: s % 11 === 0 ? 'expired' : 'submitted',
        maxScore: questions,
        totalScore: 0,
        percentage: (s * 37) % 101,
        showCorrectAnswers: false,
        items: items.map((i) => ({ ...i, question: { ...i.question, questionId: i.questionId } })),
        created: new Date(1_800_000_000_000 + s * 1000),
        learner: true,
      };
    });

  // #497: CPU time of this thread and a count of the reads, not wall-clock. Under the parallel CI run the request took
  // 1244 ms of wall-clock against ~50 ms locally (the wait for a core); the CPU it costs (reading the cursor, the
  // overview, the analysis, the response) does not depend on the load. Mongo's own work runs in another process and is
  // not counted, so the reads are counted instead (on every collection): the results are streamed by one query, and
  // nothing is read again per result.
  it('perf: 300 students x 50 questions: one query over the results, under 300 ms of CPU (ciMs)', async () => {
    await results().insertMany(perfDocs(300) as unknown as ResultDocument[]);
    await overview(); // warm up (connection, JIT)
    const reads = (['find', 'findOne', 'aggregate', 'countDocuments', 'distinct'] as const).map(
      (method) => [method, vi.spyOn(Collection.prototype, method)] as const,
    );
    try {
      const { value: res, cpuMs } = await cpuMsOf(() => get('/api/results/overview?quizId=quiz-1', alice));
      expect(res.status).toBe(200);
      expect(res.body.questions).toHaveLength(50);
      const queries = reads.flatMap(([method, spy]) =>
        spy.mock.contexts.map((c) => `${(c as Collection).collectionName}.${method}`),
      );
      // Every read of the request, on any collection: one stream over the results and the fixed access checks on the
      // owner projection – nothing per result, here or elsewhere.
      expect(queries.sort()).toEqual(
        [
          `${RESULTS_COLLECTION}.find`,
          `${QUIZ_OWNERS_COLLECTION}.find`,
          `${QUIZ_OWNERS_COLLECTION}.findOne`,
          `${QUIZ_OWNERS_COLLECTION}.aggregate`,
          `${QUIZ_OWNERS_COLLECTION}.countDocuments`,
        ].sort(),
      );
      expect(cpuMs).toBeLessThan(ciMs(300));
    } finally {
      for (const [, spy] of reads) spy.mockRestore();
    }
  });

  // #497: the absolute budget above cannot see a step quadratic in the students (300² is still fast), the growth can:
  // the overview and the analysis exactly as the service streams them, for one quiz of 8000 students against four
  // quizzes of 2000, streamed interleaved. Both sides are the same number of rows and hold the same memory, so the cost
  // of the caches is the same and does not count as growth (#873: 2000 against 8000 alone read 5.3× to 7.35× for
  // linear code). Five questions (one of each kind) keep the linear work per student small, so a quadratic step over
  // the students stands out: it costs four times as much in the one large quiz.
  it('perf: the overview and the question analysis grow linearly with the students (n → 4n, CPU time)', () => {
    const rows = new Map<number, ReturnType<typeof perfDocs>[]>();
    const compute = (students: number) => {
      const quizzes = rows.get(students) ?? Array.from({ length: 8000 / students }, () => perfDocs(students, 5));
      rows.set(students, quizzes);
      const streams = quizzes.map((quiz) => ({
        quiz,
        acc: new OverviewAccumulator('quiz-1'),
        first: new FirstAttemptCollector(),
      }));
      for (let i = 0; i < students; i += 1) {
        for (const { quiz, acc, first } of streams) {
          acc.add(quiz[i] as unknown as OverviewInput);
          first.add(quiz[i] as unknown as AnalysisInput);
        }
      }
      return streams.map(({ acc, first }) => withAnalysis(acc.result(), analyseQuestions(first)));
    };
    expect(compute(2000)).toHaveLength(4);
    expect(compute(8000)[0]!.studentCount).toBe(8000);
    const s = measureScaling(compute, 2000);
    // The same rows at both sizes: 1× is linear, 4× is quadratic; the limit is the usual one for n → 4n.
    expect(s.growth * 4, describeScaling('overview, 4×2000 vs 1×8000', 2000, s)).toBeLessThan(MAX_GROWTH_4N);
  });
});

// ------------------------------------------------------------------------------------------- no edit or delete (S10)

describe('results and attempts cannot be changed (ASM-061, S10)', () => {
  // The paths exist (reading), so a write method is 405 with Allow listing no write method (#368), never routed.
  it('ASM-061: no route edits or deletes a result or an attempt', async () => {
    const id = await takeQuiz();
    const attemptId = (await results().findOne({ _id: id }))!.attemptId;
    for (const [method, url] of [
      ['delete', `/api/results/${id}`],
      ['put', `/api/results/${id}`],
      ['patch', `/api/results/${id}`],
      ['post', '/api/results'],
      ['delete', `/api/attempts/${attemptId}`],
      ['put', `/api/attempts/${attemptId}`],
    ] as const) {
      const call = h.http()[method](url);
      const res = await call.set(await carol());
      expect(res.status, `${method} ${url}`).toBe(405);
      expect(res.headers['allow'], `${method} ${url}`).not.toMatch(new RegExp(method, 'i'));
      expect(res.headers['allow'], `${method} ${url}`).not.toMatch(/PATCH|DELETE/);
    }
    expect(await results().countDocuments({ _id: id })).toBe(1);
  });
});

// --------------------------------------------------------------------------------------- generated matrix cells (W4)

const OPS = [
  'startQuizAttempt',
  'getQuizAttemptState',
  'listMyAttempts',
  'getQuizAttempt',
  'saveAttemptAnswer',
  'submitQuizAttempt',
  'listQuizResults',
  'listQuizResultStudents',
  'getQuizResult',
  'getQuizResultSummary',
  'getQuizResultsOverview',
  'startQuizTrial',
  'scoreQuizTrial',
];
const cases = OPS.flatMap((op) => cellCases(matrix, op, { complementary: [['published', 'draft']] }));

/** Seeds what the case's facts describe: the quiz (state, chapter access), an attempt and a result, the owner. */
async function seedCase(c: CellCase, sub: string): Promise<void> {
  const facts = c.resource(sub);
  const cond = facts.conditions ?? {};
  h.quizzes.put('quiz-1', {
    state: cond['published'] === false ? 'draft' : 'published',
    chapterAccess: cond['chapter-access'] !== false,
    ownerId: facts.ownerId ?? 'someone-else',
    quiz: fullQuiz({ showCorrectAnswers: cond['show-correct-answers'] === true }),
  });
  const userId = facts.userId ?? 'someone-else';
  const now = h.clock.now();
  const quiz = await h.quizzes.getQuizForAttempt('quiz-1', { sub: 'x', roles: new Set(['teacher']) });
  const { snapshotForAttempt, createAttemptPlan, seededRng } = await import('@mish/quiz-core/attempt');
  const snap = snapshotForAttempt(quiz!.quiz, h.quizzes.quizzes.get('quiz-1')!.models);
  if (!snap.ok) throw new Error('seed snapshot');
  await h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION).insertOne({
    _id: 'att-1',
    userId,
    quizId: 'quiz-1',
    number: 1,
    state: 'in-progress',
    startedAt: now,
    deadline: null,
    timeLimit: 0,
    maxAttempts: null,
    showCorrectAnswers: false,
    quizName: 'Kvíz',
    chapterId: 'ch-1',
    chapterName: 'Mozek',
    snapshot: snap.snapshot,
    plan: createAttemptPlan(snap.snapshot, seededRng('test-only')),
    answers: {},
    writeCount: 0,
    resultId: null,
    endedAt: null,
  });
  await results().insertOne({
    _id: 'res-1',
    quizId: 'quiz-1',
    attemptId: 'att-0',
    attemptNumber: 1,
    userId,
    userName: null,
    userNameKey: '',
    name: 'Kvíz',
    nameKey: 'kviz',
    chapterId: 'ch-1',
    chapterName: 'Mozek',
    completion: 'submitted',
    maxScore: 0,
    totalScore: 0,
    percentage: 0,
    showCorrectAnswers: false,
    items: [],
    created: now,
    learner: true,
  });
  await owners().insertOne({
    _id: 'quiz-1',
    ownerId: cond['quiz-owner'] === true ? sub : 'someone-else',
    version: 1,
    deleted: false,
  });
}

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  await seedCase(c, sub);
  const headers = await h.auth(sub, [c.role]);
  switch (c.operationId) {
    case 'startQuizAttempt':
      return h.http().post('/api/attempts').set(headers).send({ quizId: 'quiz-1' });
    case 'getQuizAttemptState':
      return h.http().get('/api/attempts?quizId=quiz-1').set(headers);
    case 'listMyAttempts':
      return h.http().get('/api/attempts/mine?state=in-progress').set(headers);
    case 'getQuizAttempt':
      return h.http().get('/api/attempts/att-1').set(headers);
    case 'saveAttemptAnswer':
      return h
        .http()
        .put('/api/attempts/att-1/answers/q3')
        .set(headers)
        .send({ clientSeq: 1, answer: { type: 'OPEN_TEXT', text: 'x' } });
    case 'submitQuizAttempt':
      return h
        .http()
        .post('/api/attempts/att-1/submit')
        .set({ ...headers, 'Idempotency-Key': 'cell-key-1' })
        .send({ answers: [] });
    case 'listQuizResults':
      return h.http().get('/api/results').set(headers);
    case 'listQuizResultStudents':
      return h.http().get('/api/results/students?quizId=quiz-1').set(headers);
    case 'getQuizResult':
      return h.http().get('/api/results/res-1').set(headers);
    case 'getQuizResultSummary':
      return h.http().get('/api/results/res-1/summary').set(headers);
    case 'getQuizResultsOverview':
      return h.http().get('/api/results/overview?quizId=quiz-1').set(headers);
    case 'startQuizTrial':
      return h.http().post('/api/attempts/trials').set(headers).send({ quizId: 'quiz-1' });
    case 'scoreQuizTrial': {
      // Another teacher is scored only where the quiz shows its answers (ASM-091, trial.test.ts): the cell is the matrix's.
      const stored = h.quizzes.quizzes.get('quiz-1');
      if (stored) stored.quiz = { ...stored.quiz, showCorrectAnswers: true };
      // What a trial of this quiz shows, read as its owner: the cell under test is the score alone.
      const seen = await h
        .http()
        .post('/api/attempts/trials')
        .set(await h.auth('root', ['admin']))
        .send({ quizId: 'quiz-1' });
      type Shown = { questionId: string; items?: { itemId: string }[]; letters?: { color: string }[] };
      const presentation = (seen.body as { questions: Shown[] }).questions.map((q) => ({
        questionId: q.questionId,
        ...(q.items ? { order: q.items.map((i) => i.itemId) } : {}),
        ...(q.letters ? { colors: q.letters.map((l) => l.color).join('') } : {}),
      }));
      return h
        .http()
        .post('/api/attempts/trials/score')
        .set(headers)
        .send({ quizId: 'quiz-1', quizVersion: 1, presentation, answers: [] });
    }
    default:
      throw new Error(`no call for ${c.operationId}`);
  }
}

describe('assessment: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await callCase(c);
    if (c.operationId === 'listQuizResults') {
      expect(res.status).toBe(200);
      expect(ids(res.body).includes('res-1')).toBe(c.expected.allowed);
      return;
    }
    if (c.operationId === 'listQuizResultStudents') {
      // #1000: the same filter as listQuizResults; the seeded result is a student's (`learner`).
      expect(res.status).toBe(200);
      expect((res.body as { total: number }).total === 1).toBe(c.expected.allowed);
      return;
    }
    if (c.operationId === 'listMyAttempts') {
      // ASM-065: a filter of own attempts like the state: allowed lists att-1, denied an empty list (never 403/404).
      expect(res.status).toBe(200);
      expect((res.body as { attemptId: string }[]).some((a) => a.attemptId === 'att-1')).toBe(c.expected.allowed);
      return;
    }
    if (c.operationId === 'getQuizAttemptState') {
      // A filter of own attempts: allowed shows the running attempt, denied an empty state (never 403/404).
      expect(res.status).toBe(200);
      expect(res.body.running?.attemptId === 'att-1').toBe(c.expected.allowed);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    const facts = c.resource(`${c.role}-sub`).conditions ?? {};
    // Documented exception (main 30. 11. decision 1, D7): a quiz a student may not see does not exist for them – the
    // port answers null and the loader 404s before the matrix would say 403.
    const invisible =
      c.operationId === 'startQuizAttempt' &&
      c.role === 'student' &&
      (facts['published'] === false || facts['chapter-access'] === false);
    expect(res.status).toBe(invisible ? 404 : c.expected.status);
    const roleGate = requiredRoles(matrix, c.operationId);
    const code =
      roleGate.length > 0 && !roleGate.includes(c.role)
        ? 'ROLE_REQUIRED'
        : invisible || c.expected.status === 404
          ? 'NOT_FOUND'
          : 'NOT_PERMITTED';
    expect(res.body.code).toBe(code);
    // A refused call changes nothing (AUTH-011).
    expect(await h.t.db.collection(ATTEMPTS_COLLECTION).countDocuments({})).toBe(1);
    expect(await h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION).findOne({ _id: 'att-1' })).toMatchObject({
      state: 'in-progress',
      answers: {},
    });
  });

  it('the generated cases cover every assessment operation with allowed and denied cells', () => {
    for (const op of OPS) {
      const mine = cases.filter((c) => c.operationId === op && c.shadowedBy === undefined);
      expect(
        mine.some((c) => c.expected.allowed),
        op,
      ).toBe(true);
      expect(
        mine.some((c) => !c.expected.allowed),
        op,
      ).toBe(true);
    }
  });
});
