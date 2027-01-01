// Whose things are (#1062, CRS-019): the accesses of a managed chapter or course name a group, its owner and a
// student, and nothing else of them. A field added to either answer must be added here knowingly.
import { describe, expect, expectTypeOf, it } from 'vitest';
import { GetQuizResponse } from '../src/generated/quizzes.zod';
import type { ChapterAccessGrant } from '../src/generated/chapters';
import type { CourseAccessGrant } from '../src/generated/courses';
import { ListChapterAccessGrantsResponse } from '../src/generated/chapters.zod';
import { ListCourseAccessGrantsResponse } from '../src/generated/courses.zod';
import { ApiError, savedBy } from '../src';

const ACCESS = ['target', 'validFrom', 'validTo'];

/** The generated `allOf` is an intersection of objects: every field of every part, once each. */
function fieldsOf(schema: unknown): string[] {
  const { shape, def } = schema as { shape?: object; def?: { left?: unknown; right?: unknown } };
  if (shape) return Object.keys(shape);
  return [...new Set([...fieldsOf(def?.left), ...fieldsOf(def?.right)])];
}

describe('the accesses', () => {
  it('a course: exact fields', () => {
    const fields = fieldsOf(ListCourseAccessGrantsResponse.element).sort();
    expect(fields).toEqual(
      [
        ...ACCESS,
        'id',
        'courseId',
        'creatorId',
        'creatorName',
        'createdByAdmin',
        'unreachedChapterIds',
        'created',
        'groupName',
        'groupOwnerName',
        'userName',
      ].sort(),
    );
    expectTypeOf<CourseAccessGrant['groupOwnerName']>().toEqualTypeOf<string | null | undefined>();
  });

  it('a chapter: exact fields', () => {
    const fields = fieldsOf(ListChapterAccessGrantsResponse.element).sort();
    expect(fields).toEqual(
      [
        ...ACCESS,
        'id',
        'chapterId',
        'origin',
        'active',
        'groupName',
        'groupOwnerName',
        'userName',
        'creatorId',
        'created',
      ].sort(),
    );
    expectTypeOf<ChapterAccessGrant['groupOwnerName']>().toEqualTypeOf<string | null | undefined>();
  });

  it('a quiz with questions names its owner', () => {
    expect(fieldsOf(GetQuizResponse)).toContain('ownerName');
  });
});

describe('who saved, in a save conflict', () => {
  const conflict = (params: Record<string, unknown>) =>
    new ApiError({ type: 'about:blank', title: 'x', status: 409, code: 'VERSION_CONFLICT', params });

  it('oneself, a colleague by name, or nobody', () => {
    expect(savedBy(conflict({ currentVersion: 2, savedBySelf: true }))).toEqual({ who: 'self', name: '' });
    expect(savedBy(conflict({ savedByName: 'Dana' }))).toEqual({ who: 'named', name: 'Dana' });
    expect(savedBy(conflict({ currentVersion: 2 }))).toEqual({ who: 'other', name: '' });
    expect(savedBy(new Error('offline'))).toEqual({ who: 'other', name: '' });
  });
});
