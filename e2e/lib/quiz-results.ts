// What the quiz results e2e (features/kvizy-vysledky.feature, specs/models-delete.spec.ts) needs on the stack, built
// through the API: a published chapter with a quiz of alice's and bart's submitted attempt, and a chapter without
// quizzes. Own names per run (a token in them), so workers and the seed never meet, and deleted afterwards. Written
// before `seed:quiz` existed and independent of it: nothing here reads the seed beyond the published model.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { apiAs, createChapterViaApi, deleteChapterViaApi } from './api';
import { readSeed } from './seed';

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

/** The answers bart gives: the first question right, the second wrong, so the result is 1 of 2 points (50 %). */
export const RESULT_OF_BART = { totalScore: 1, maxScore: 2, percentage: 50 } as const;
const RIGHT = 'femur';
const WRONG = 'tibie';

/** Open questions only: no item ids to look up, the key is a text (a marker never shown to a student). */
export function resultsQuizInput(options: { name: string; chapterId: string | null; first?: string; second?: string }) {
  const question = (text: string, key: string) => ({
    type: 'OPEN_TEXT',
    questionText: text,
    points: 1,
    key: { type: 'OPEN_TEXT', acceptableAnswers: [key], exactMatch: false },
  });
  return {
    name: options.name,
    description: 'Kvíz pro e2e výsledky.',
    chapterId: options.chapterId,
    timeLimit: 0,
    maxAttempts: null,
    showCorrectAnswers: false,
    questions: [
      question(options.first ?? 'Která kost je nejdelší?', RIGHT),
      question(options.second ?? 'Která kost leží pod kolenem?', 'holenni'),
    ],
  };
}

export interface ResultsFixture {
  run: string;
  chapter: { id: string; name: string };
  bareChapter: { id: string; name: string };
  quiz: { id: string; name: string; questions: [string, string] };
  /** bart's result of the quiz. */
  resultId: string;
  cleanup: () => Promise<void>;
}

async function publishedChapter(api: APIRequestContext, name: string) {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const created = await createChapterViaApi(api, { name, modelId });
  const published = await ok<{ version: number }>(
    await api.post(`/api/chapters/${created.id}/publish`, {
      data: { version: created.version, access: { audience: 'all-authenticated' } },
    }),
    `publish chapter ${name}`,
  );
  return { id: created.id, version: published.version };
}

export async function deleteQuiz(api: APIRequestContext, id: string) {
  const current = await api.get(`/api/quizzes/${id}/summary`);
  if (current.status() === 404) return;
  const { version } = await ok<{ version: number }>(current, `read quiz ${id}`);
  const response = await api.delete(`/api/quizzes/${id}?version=${version}`);
  if (response.status() !== 204) throw new Error(`delete quiz ${id}: ${response.status()}`);
}

/** Creates the fixture (as alice, then as bart) and returns it with its `cleanup`. */
export async function createResultsFixture(): Promise<ResultsFixture> {
  const run = `${process.pid}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const alice = await apiAs('alice');
  const bart = await apiAs('bart');
  const made: { chapters: { id: string; version: number }[]; quizzes: string[] } = { chapters: [], quizzes: [] };
  const cleanup = async () => {
    try {
      for (const id of made.quizzes) await deleteQuiz(alice, id);
      for (const chapter of made.chapters) {
        const current = await alice.get(`/api/chapters/${chapter.id}`);
        if (current.ok())
          await deleteChapterViaApi(alice, {
            id: chapter.id,
            version: ((await current.json()) as { version: number }).version,
          });
      }
    } finally {
      await alice.dispose();
      await bart.dispose();
    }
  };
  try {
    const chapterName = `Kapitola s kvízem (e2e) ${run}`;
    const bareName = `Kapitola bez kvízů (e2e) ${run}`;
    const chapter = await publishedChapter(alice, chapterName);
    made.chapters.push(chapter);
    const bareChapter = await publishedChapter(alice, bareName);
    made.chapters.push(bareChapter);

    const quizName = `Kosti stehna (e2e) ${run}`;
    const created = await ok<{ id: string; version: number }>(
      await alice.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: resultsQuizInput({ name: quizName, chapterId: chapter.id }),
      }),
      'create quiz',
    );
    made.quizzes.push(created.id);
    await ok(
      await alice.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }),
      'publish quiz',
    );

    // bart takes the quiz and submits: the first answer right, the second wrong.
    const attempt = await ok<{ attemptId: string; questions: { questionId: string }[] }>(
      await bart.post('/api/attempts', { data: { quizId: created.id } }),
      'start attempt',
    );
    const [first, second] = attempt.questions.map((q) => q.questionId) as [string, string];
    const result = await ok<{ id: string }>(
      await bart.post(`/api/attempts/${attempt.attemptId}/submit`, {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          answers: [
            { questionId: first, answer: { type: 'OPEN_TEXT', text: RIGHT } },
            { questionId: second, answer: { type: 'OPEN_TEXT', text: WRONG } },
          ],
        },
      }),
      'submit attempt',
    );
    // The owner projection of `assessment` learns the quiz from an outbox event (eventual, R49): until it does, alice sees
    // no result of her own quiz. The fixture is ready once she does.
    const until = Date.now() + 60_000;
    for (;;) {
      const page = await ok<{ total: number }>(
        await alice.get(`/api/results?quizId=${created.id}`),
        'list results as the owner',
      );
      if (page.total > 0) break;
      if (Date.now() > until) throw new Error('the owner of the quiz does not see the result after 60 s');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return {
      run,
      chapter: { id: chapter.id, name: chapterName },
      bareChapter: { id: bareChapter.id, name: bareName },
      quiz: { id: created.id, name: quizName, questions: [first, second] },
      resultId: result.id,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
