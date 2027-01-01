import { loadMatrix, pendingFilterFor, type PendingFilter, type Principal, type Role } from '@mish/service-kit';
import type { TestDatabase } from '@mish/service-kit/testing/mongo';
import type { Document, Filter } from 'mongodb';
import { expect } from 'vitest';

/**
 * For the tests of the modules' list filters: which documents a filter matches, per condition of the permission matrix
 * and per combination of roles. The caller is always `alice`; `bob` is somebody else.
 */
export const matrix = loadMatrix();

const alice = (...roles: Role[]): Principal => ({ sub: 'alice', roles: new Set(roles) });
export const STUDENT = alice('student');
export const TEACHER = alice('student', 'teacher');
export const ADMIN = alice('student', 'admin');
export const BOTH = alice('student', 'teacher', 'admin');

export const only = (...when: string[]): PendingFilter => either(when);
export const either = (...alternatives: string[][]): PendingFilter => ({
  unrestricted: false,
  anyOf: alternatives.map((when) => ({ action: 'test', role: 'student' as const, when })),
});
export const NOTHING: PendingFilter = { unrestricted: false, anyOf: [] };
export const ALL: PendingFilter = { unrestricted: true, anyOf: [] };
export const past = new Date('2000-01-01T00:00:00Z');

export async function seed(t: TestDatabase, name: string, docs: Document[]): Promise<void> {
  await t.db.collection<Document>(name).insertMany(docs);
}
export async function matched(t: TestDatabase, name: string, filter: unknown): Promise<string[]> {
  if (filter === null) return [];
  const docs = await t.db
    .collection<Document>(name)
    .find(filter as Filter<Document>)
    .toArray();
  return docs.map((d) => String(d._id)).sort();
}

/**
 * The operations whose list filter a module turns into a query. `list-operations.test.ts` fails when a route or a
 * `pendingFilterFor` call of the API uses an operation that is neither here nor among its exceptions.
 */
export const LIST_OPERATIONS = {
  assessment: ['listQuizResults', 'listQuizResultStudents', 'listMyAttempts', 'getQuizAttemptState'],
  chapters: ['getChapter', 'getChapterVersion', 'searchChapters', 'listChapters'],
  courses: ['listGroups', 'listCourses'],
  models: ['listModels', 'listModelsByIds', 'downloadModelPicture'],
  operations: ['listOperations'],
  quizzes: ['listQuizzes', 'getQuizSummary'],
} as const;

/** An alternative of the real matrix that a module did not know would match nothing without a sound. */
export async function expectExpressible(
  operation: string,
  compile: (one: PendingFilter, principal: Principal) => unknown,
): Promise<void> {
  for (const principal of [STUDENT, TEACHER, ADMIN, BOTH])
    for (const alternative of pendingFilterFor(matrix, operation, principal).anyOf) {
      const query = await compile({ unrestricted: false, anyOf: [alternative] }, principal);
      expect(query, `${operation}: ${alternative.action}`).not.toBeNull();
    }
}
