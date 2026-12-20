// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chapterInCourseHref,
  CHAPTERS_BASE_PATH,
  COURSE_GROUPS_HREF,
  COURSE_PARAM,
  COURSE_PROGRESS_KEY,
  courseHref,
  COURSES_BASE_PATH,
  forgetCourse,
  rememberCourse,
  rememberedCourse,
} from '../src/index';

const memory = () => JSON.parse(sessionStorage.getItem('mish.course-context') ?? '{}') as Record<string, string>;

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('links between the reader and the course pages (#381)', () => {
  it('the course pages live in the remote courses, the reader in the remote chapters (apps/shell/src/remotes.ts)', () => {
    expect([COURSES_BASE_PATH, CHAPTERS_BASE_PATH]).toEqual(['/courses', '/chapters']);
  });

  it('a course page and a chapter read in a course, ids encoded', () => {
    expect(courseHref('K')).toBe('/courses/K');
    expect(courseHref('a/b')).toBe('/courses/a%2Fb');
    expect(chapterInCourseHref('c1', 'K')).toBe('/chapters/c1?course=K');
    expect(chapterInCourseHref('a b', 'x/y')).toBe('/chapters/a%20b?course=x%2Fy');
  });

  it('#457: the groups page is in the remote courses', () => {
    expect(COURSE_GROUPS_HREF).toBe('/courses/groups');
  });

  it('the reader key and the progress key keep their values (NAV-009, #389 CH-030)', () => {
    expect(COURSE_PARAM).toBe('course');
    expect(COURSE_PROGRESS_KEY).toBe('course-progress');
  });
});

describe('the course a chapter is read in, remembered for the tab (NAV-009)', () => {
  it('remembers, reads and forgets per chapter', () => {
    expect(rememberedCourse('c1')).toBeNull();
    rememberCourse('c1', 'K');
    rememberCourse('c2', 'L');
    expect([rememberedCourse('c1'), rememberedCourse('c2')]).toEqual(['K', 'L']);
    forgetCourse('c1');
    expect(memory()).toEqual({ c2: 'L' });
  });

  it('keeps at most 50 chapters, the newest win', () => {
    for (let i = 0; i < 55; i++) rememberCourse(`c${i}`, 'K');
    expect(Object.keys(memory())).toHaveLength(50);
    expect(rememberedCourse('c0')).toBeNull();
    expect(rememberedCourse('c54')).toBe('K');
  });

  it('a broken or foreign entry reads as nothing', () => {
    sessionStorage.setItem('mish.course-context', '{nope');
    expect(rememberedCourse('c1')).toBeNull();
    sessionStorage.setItem('mish.course-context', JSON.stringify({ c1: 7, c2: '' }));
    expect([rememberedCourse('c1'), rememberedCourse('c2')]).toEqual([null, null]);
  });

  it('a full or blocked storage only warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => rememberCourse('c1', 'K')).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
