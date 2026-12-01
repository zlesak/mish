/* global __ENV */
// setup()/teardown() shared by the scenarios: sessions for the students, and the quiz the run works on, created through
// the API as the teacher `alice` of the test realm. Nothing is seeded outside the API and nothing persists after
// teardown except the results of the attempts (a staging-like stack is torn down with `down -v` after the run).
import { check, fail } from 'k6';
import { call, login, loginMany } from './client.js';
import { examQuizInput, studentName } from './plan.js';

export const USERS = Number(__ENV.USERS || 300);
/** One id per run, made in setup() and handed to the VUs in its data (a module constant would differ per VU). */
export const newRunId = () => (__ENV.RUN_ID || Date.now().toString(16)).toLowerCase();

/** Signs in `count` students (created by create-users.sh) and the teacher; fails the run when a sign-in is refused. */
export function signIn(count = USERS) {
  const names = Array.from({ length: count }, (_, i) => studentName(i));
  const students = loginMany(names);
  const missing = students.filter((s) => s === null).length;
  if (missing > 0) fail(`${missing} of ${count} students could not sign in; run perf/k6/create-users.sh first`);
  const teacher = login(__ENV.TEACHER || 'alice');
  if (!teacher) fail('the teacher could not sign in');
  return { students, teacher };
}

/** Creates and publishes the exam quiz; returns its id and version. */
export function createExamQuiz(teacher, runId, options = {}) {
  const created = call(teacher, 'POST', '/api/quizzes', {
    body: examQuizInput(runId, options),
    op: 'seed',
    extraTags: { scope: 'seed' },
    runId,
    expected: [201],
  });
  if (!check(created, { 'quiz created': (r) => r.status === 201 }))
    fail(`createQuiz: ${created.status} ${created.body}`);
  const quiz = created.json();
  const published = call(teacher, 'POST', `/api/quizzes/${quiz.id}/publish`, {
    body: { version: quiz.version },
    op: 'seed',
    extraTags: { scope: 'seed' },
    runId,
    expected: [200],
  });
  if (!check(published, { 'quiz published': (r) => r.status === 200 }))
    fail(`publishQuiz: ${published.status} ${published.body}`);
  return { quizId: quiz.id, questionCount: quiz.questions.length };
}

/** Deletes the quiz again (results stay readable, ASM-043); a failure is only logged: the stack is thrown away anyway. */
export function deleteExamQuiz(teacher, quizId) {
  const current = call(teacher, 'GET', `/api/quizzes/${quizId}/summary`, {
    op: 'seed',
    extraTags: { scope: 'seed' },
    expected: [200, 404],
  });
  if (current.status !== 200) return;
  call(teacher, 'DELETE', `/api/quizzes/${quizId}?version=${current.json().version}`, {
    op: 'seed',
    extraTags: { scope: 'seed' },
    expected: [204, 404, 409],
  });
}
