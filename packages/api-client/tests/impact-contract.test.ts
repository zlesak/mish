// What a teacher reads before taking something away (CRS-048, CRS-049; #1062): counts and course names, never a
// student. A field added to either answer must be added here knowingly.
import { describe, expect, it } from 'vitest';
import { GetChapterCollaboratorImpactResponse } from '../src/generated/chapters.zod';
import { GetCourseImpactResponse } from '../src/generated/courses.zod';

describe('CRS-048, CRS-049 the answers about who loses access', () => {
  it('a course: students altogether and per chapter', () => {
    expect(Object.keys(GetCourseImpactResponse.shape)).toEqual(['students', 'everyone', 'from', 'chapters']);
    expect(Object.keys(GetCourseImpactResponse.shape.chapters.element.shape)).toEqual([
      'chapterId',
      'students',
      'everyone',
    ]);
  });

  it('a collaborator of a chapter: students altogether and per course, the course by name', () => {
    expect(Object.keys(GetChapterCollaboratorImpactResponse.shape)).toEqual([
      'students',
      'everyone',
      'from',
      'courses',
    ]);
    expect(Object.keys(GetChapterCollaboratorImpactResponse.shape.courses.element.shape)).toEqual([
      'courseId',
      'name',
      'students',
      'everyone',
    ]);
  });
});
