// What the overview's e2e (features/prehled.feature, V11-10) needs on the stack, made through the API: for the student a
// published chapter of alice's that bart has partly read and a quiz of alice's that bart has started; for the teacher
// the drafts of alice and of dana, a quiz with a finding (its model unpublished afterwards, QZ-047) and a quiz that
// a student submitted. Own names per run, everything deleted afterwards.
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { apiAs } from './api';
import { disposeOwnChapter, ownChapterFixture, type OwnChapter } from './chapters';
import {
  createOwnModel,
  createOwnQuiz,
  deleteModels,
  deleteQuizzes,
  quizName,
  unpublishModel,
} from './quiz-editor-fixture';
import { createQuizViaApi, type QuizFixture } from './quiz-player-fixture';
import { createResultsFixture, deleteQuiz, type ResultsFixture } from './quiz-results';

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

/**
 * Who has something started in the overview scenario: carol, an administrator without `teacher`, whose overview shows it
 * under her tasks (NAV-033).
 * bart is not used: the other specs leave him many running attempts, and the overview lists only the five with the
 * earliest deadlines, so his own would sometimes not be among them. Nobody else uses carol's attempts or reading.
 */
export const STUDENT = 'carol' as const;

export interface StudentOverview {
  chapter: OwnChapter;
  /** A second chapter of alice's that the student has read to the end (#252: not offered by "Pokračovat ve čtení"). */
  finished: OwnChapter;
  /** The subchapter the student read last (the link of "Pokračovat" points to it). */
  lastSubchapterId: string;
  quiz: QuizFixture;
  attemptId: string;
  cleanup: () => Promise<void>;
}

/**
 * the student has read two of the three subchapters of alice's own chapter and has a running attempt of alice's quiz without a
 * time limit (it cannot expire during the run).
 */
export async function studentOverviewFixture(): Promise<StudentOverview> {
  const chapter = await ownChapterFixture();
  const finished = await ownChapterFixture();
  const alice = await apiAs('alice');
  const bart = await apiAs(STUDENT);
  let quiz: QuizFixture | undefined;
  const cleanup = async () => {
    try {
      if (quiz) await deleteQuiz(alice, quiz.id);
    } finally {
      await alice.dispose();
      await bart.dispose();
      await disposeOwnChapter(chapter);
      await disposeOwnChapter(finished);
    }
  };
  try {
    for (const subchapterId of finished.subchapterIds)
      await ok(
        await bart.put(`/api/chapters/${finished.id}/reading-progress`, { data: { subchapterId, read: true } }),
        `reading progress ${subchapterId}`,
      );
    for (const subchapterId of chapter.subchapterIds.slice(0, 2))
      await ok(
        await bart.put(`/api/chapters/${chapter.id}/reading-progress`, { data: { subchapterId, read: true } }),
        `reading progress ${subchapterId}`,
      );
    quiz = await createQuizViaApi(alice, { texture: false, timeLimit: 0 });
    const attempt = await ok<{ attemptId: string }>(
      await bart.post('/api/attempts', { data: { quizId: quiz.id } }),
      'start attempt',
    );
    return {
      chapter,
      finished,
      lastSubchapterId: chapter.subchapterIds[1]!,
      quiz,
      attemptId: attempt.attemptId,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export interface TeacherOverview {
  /** alice's draft quiz and dana's (a teacher sees every quiz, Q10 A, but "Moje koncepty" is only the own ones). */
  ownDraft: { id: string; name: string };
  foreignDraft: { id: string; name: string };
  /** alice's quiz whose model was unpublished after the save: one finding. */
  broken: { id: string; name: string };
  /** alice's quiz with bart's submitted attempt (1 of 2 answers right). */
  submitted: ResultsFixture;
  cleanup: () => Promise<void>;
}

/**
 * Waits until alice's quiz is in `listQuizzes?hasIssues=true` (PV-8, #233): the count is a stored projection, updated by
 * the quizzes' consumer of ModelUnpublished after the relay delivered it (AS-05), not computed when the overview asks.
 * The scenario opens the overview only after that, so the block does not race the consumer.
 */
export async function waitForQuizIssue(quiz: { id: string; name: string }): Promise<void> {
  const alice = await apiAs('alice');
  try {
    await expect
      .poll(
        async () => {
          const res = await alice.get('/api/quizzes', {
            params: { hasIssues: 'true', name: quiz.name, size: '100' },
          });
          if (!res.ok()) return false;
          const body = (await res.json()) as { elements: { id: string }[] };
          return body.elements.some((e) => e.id === quiz.id);
        },
        { message: `quiz ${quiz.name} in hasIssues=true`, timeout: 30_000, intervals: [250, 500, 1_000] },
      )
      .toBe(true);
  } finally {
    await alice.dispose();
  }
}

/** A draft quiz of dana's (lib/quiz-editor-fixture.ts only knows alice). */
async function danaDraft(name: string): Promise<{ id: string; name: string }> {
  const dana = await apiAs('dana');
  try {
    const created = await ok<{ id: string }>(
      await dana.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {
          name,
          description: 'Koncept druhé učitelky pro e2e přehledu.',
          chapterId: null,
          timeLimit: 10,
          maxAttempts: null,
          showCorrectAnswers: false,
          questions: [
            {
              type: 'OPEN_TEXT',
              questionText: 'Která kost je nejdelší?',
              points: 1,
              key: { type: 'OPEN_TEXT', acceptableAnswers: ['femur'], exactMatch: false },
            },
          ],
        },
      }),
      `create dana's quiz ${name}`,
    );
    return { id: created.id, name };
  } finally {
    await dana.dispose();
  }
}

async function deleteDanaQuiz(id: string): Promise<void> {
  const dana = await apiAs('dana');
  try {
    const current = await dana.get(`/api/quizzes/${id}/with-answers`);
    if (current.status() === 404) return;
    const { version } = (await current.json()) as { version: number };
    await dana.delete(`/api/quizzes/${id}?version=${version}`);
  } finally {
    await dana.dispose();
  }
}

/** Builds the teacher's data; the quizzes are created last-first so the newest drafts are the ones of this run. */
export async function teacherOverviewFixture(): Promise<TeacherOverview> {
  const made = { quizzes: [] as string[], models: [] as string[], dana: [] as string[] };
  let submitted: ResultsFixture | undefined;
  const cleanup = async () => {
    await deleteQuizzes(made.quizzes);
    for (const id of made.dana) await deleteDanaQuiz(id);
    await deleteModels(made.models);
    await submitted?.cleanup();
  };
  try {
    submitted = await createResultsFixture();
    const model = await createOwnModel(quizName('Koule přehledu'));
    made.models.push(model.modelId);
    const broken = await createOwnQuiz(quizName('Kvíz k opravě'), model);
    made.quizzes.push(broken.id);
    // The finding: the quiz was saved with a published model, which is then taken back (QZ-043, MODEL_NOT_PUBLISHED).
    await unpublishModel(model.modelId);
    await waitForQuizIssue(broken);
    const foreignDraft = await danaDraft(quizName('Koncept dany'));
    made.dana.push(foreignDraft.id);
    const ownDraft = await createOwnQuiz(quizName('Koncept alice'));
    made.quizzes.push(ownDraft.id);
    return {
      ownDraft: { id: ownDraft.id, name: ownDraft.name },
      foreignDraft,
      broken: { id: broken.id, name: broken.name },
      submitted,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
