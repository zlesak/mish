// QZ-094, ASM-096: "Vysvětlení v textu" – which questions of a scored view get a link to a subchapter, and when none.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { chapterOutlines, correctAnswers, expectShape, fullQuiz, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(() => h.close());

const PLACE = { id: 'sub-kmen', title: 'Mozkový kmen' };

/** q1…q3 name the place, the rest none. */
function quizWithPlaces(chapterId: string | null = 'ch-1') {
  const quiz = fullQuiz({ chapterId, maxAttempts: null, showCorrectAnswers: false });
  return {
    ...quiz,
    questions: quiz.questions.map((q, i) => (i < 3 ? { ...q, subchapterId: PLACE.id } : q)),
  };
}

beforeEach(() => {
  chapterOutlines.clear();
  chapterOutlines.set('ch-1', [PLACE]);
  chapterOutlines.set('ch-hidden', [PLACE]);
});

const student = () => h.auth('bart', ['student']);

/** q1 right, q2 wrong, q3 unanswered. */
async function handIn(quizId: string) {
  const as = await student();
  const started = await h.http().post('/api/attempts').set(as).send({ quizId });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  // Nothing of the place before the attempt is over.
  expect(JSON.stringify(started.body)).not.toContain(PLACE.id);
  const read = await h.http().get(`/api/attempts/${started.body.attemptId}`).set(as);
  expect(JSON.stringify(read.body)).not.toContain(PLACE.id);
  const [q1] = correctAnswers(started.body);
  const res = await h
    .http()
    .post(`/api/attempts/${started.body.attemptId}/submit`)
    .set(as)
    .set('Idempotency-Key', `key-${started.body.attemptId}`)
    .send({ answers: [q1, { questionId: 'q2', answer: { type: 'MULTIPLE_CHOICE', itemIds: ['o2-2'] } }] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

const places = (body: { items: { textPlace?: unknown }[] }) => body.items.map((i) => i.textPlace);
const readResult = async (id: string) =>
  (
    await h
      .http()
      .get(`/api/results/${id}`)
      .set(await student())
  ).body;

describe('ASM-096: the place in the text on a result', () => {
  it('links the wrong and the unanswered question, never the right one, with hidden answers too', async () => {
    h.quizzes.put('tp-1', { quiz: quizWithPlaces() });
    const submitted = await handIn('tp-1');
    const place = { chapterId: 'ch-1', subchapterId: PLACE.id, subchapterName: PLACE.title };
    expect(places(submitted).slice(0, 4)).toEqual([undefined, place, place, undefined]);
    expect(submitted.showsCorrectAnswers).toBe(false);
    expectShape('QuizResult', submitted);
    expect(places(await readResult(submitted.id))).toEqual(places(submitted));
  });

  it('is taken as the quiz and the chapter are now: added later, renamed, gone', async () => {
    const quiz = h.quizzes.put('tp-2', { quiz: fullQuiz({ chapterId: 'ch-1', maxAttempts: null }) });
    const { id } = await handIn('tp-2');
    expect(places(await readResult(id)).filter(Boolean)).toEqual([]);
    quiz.quiz = quizWithPlaces();
    chapterOutlines.set('ch-1', [{ id: PLACE.id, title: 'Kmen' }]);
    expect((await readResult(id)).items[1].textPlace.subchapterName).toBe('Kmen');
    chapterOutlines.set('ch-1', [{ id: 'another', title: 'Jiná' }]);
    expect(places(await readResult(id)).filter(Boolean)).toEqual([]);
    chapterOutlines.delete('ch-1');
    expect(places(await readResult(id)).filter(Boolean)).toEqual([]);
  });

  it('tells nothing of a chapter the reader may not read, and nothing once the quiz has no chapter', async () => {
    const quiz = h.quizzes.put('tp-3', { quiz: quizWithPlaces() });
    const { id } = await handIn('tp-3');
    for (const chapterId of ['ch-hidden', null]) {
      quiz.quiz = quizWithPlaces(chapterId);
      const body = await readResult(id);
      expect(places(body).filter(Boolean)).toEqual([]);
      expect(JSON.stringify(body)).not.toContain(PLACE.title);
    }
  });

  it('asks whether the one who reads may read the chapter, not the one who answered', async () => {
    chapterOutlines.set('ch-carol', [PLACE]);
    h.quizzes.put('tp-5', { quiz: quizWithPlaces('ch-carol') });
    const submitted = await handIn('tp-5');
    expect(places(submitted).filter(Boolean)).toEqual([]);
    const read = await h
      .http()
      .get(`/api/results/${submitted.id}`)
      .set(await h.auth('carol', ['admin']));
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.items[1].textPlace).toMatchObject({ subchapterId: PLACE.id });
  });

  it('shows the same on a trial', async () => {
    h.quizzes.put('tp-4', { quiz: quizWithPlaces() });
    const as = await h.auth('alice', ['teacher']);
    const trial = await h.http().post('/api/attempts/trials').set(as).send({ quizId: 'tp-4' });
    expect(trial.status, JSON.stringify(trial.body)).toBe(200);
    expect(JSON.stringify(trial.body)).not.toContain(PLACE.id);
    const presentation = trial.body.questions.map(
      (q: {
        questionId: string;
        items?: { itemId: string }[];
        rightItems?: { itemId: string }[];
        letters?: { color: string }[];
      }) => ({
        questionId: q.questionId,
        ...(q.items || q.rightItems ? { order: (q.items ?? q.rightItems)!.map((i) => i.itemId) } : {}),
        ...(q.letters ? { colors: q.letters.map((l) => l.color).join('') } : {}),
      }),
    );
    const score = await h
      .http()
      .post('/api/attempts/trials/score')
      .set(as)
      .send({ quizId: 'tp-4', quizVersion: trial.body.quizVersion, presentation, answers: [] });
    expect(score.status, JSON.stringify(score.body)).toBe(200);
    expect(score.body.items[0].textPlace).toMatchObject({ subchapterId: PLACE.id, subchapterName: PLACE.title });
    expectShape('QuizTrialResult', score.body);
  });
});
