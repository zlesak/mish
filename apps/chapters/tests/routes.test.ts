import { describe, expect, it } from 'vitest';
import { CHAPTERS_BASE_PATH, chapterInCourseHref } from '@mish/course-context';
import { COURSE_PARAM, hrefs, routes } from '../src/routes';

// #381: the course pages (remote courses) open a chapter in a course through @mish/course-context; the link must be
// this remote's reader with the course key it reads.
describe('the reader as the course pages link to it', () => {
  it('a chapter read in a course is the reader with ?course=', () => {
    expect(chapterInCourseHref('a/b', 'K 1')).toBe(`${hrefs.detail(CHAPTERS_BASE_PATH, 'a/b')}?${COURSE_PARAM}=K%201`);
    expect(routes.detail.path).toBe(':chapterId');
  });

  it('has no course routes of its own any more (the remote courses has them)', () => {
    expect(Object.values(routes).map((r) => r.path)).not.toContainEqual(expect.stringMatching(/^courses/));
  });

  it('#457: has no group routes either (the remote courses has them, @mish/course-context links there)', () => {
    expect(Object.values(routes).map((r) => r.path)).not.toContainEqual(expect.stringMatching(/^(groups|join)/));
  });
});
