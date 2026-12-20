import { describe, expect, it } from 'vitest';
import { COURSE_GROUPS_HREF, COURSES_BASE_PATH, courseHref } from '@mish/course-context';
import { hrefs, routes } from '../src/routes';

// #381: the reader (remote chapters) links to the course page through @mish/course-context. Remotes never import each
// other (MF-02); the chapters' "Založit skupinu" into this remote's groups goes the same way (#457).
describe('links between the remotes courses and chapters', () => {
  it("the reader's link to a course is this remote's course page", () => {
    expect(courseHref('a/b')).toBe(hrefs.detail(COURSES_BASE_PATH, 'a/b'));
    expect(routes.detail.path).toBe(':courseId');
  });

  it('#457: "Založit skupinu" of the chapters\' access form is this remote\'s groups page', () => {
    expect(COURSE_GROUPS_HREF).toBe(hrefs.groups(COURSES_BASE_PATH));
  });

  it('#457: the group pages and joining with a code are routes of this remote', () => {
    expect([routes.groups, routes.group, routes.join]).toEqual([
      { path: 'groups', role: 'teacher' },
      { path: 'groups/:groupId', example: 'seed:group', role: 'teacher' },
      { path: 'join' },
    ]);
    expect([hrefs.groups(COURSES_BASE_PATH), hrefs.join(COURSES_BASE_PATH)]).toEqual([
      '/courses/groups',
      '/courses/join',
    ]);
    expect(hrefs.group(COURSES_BASE_PATH, 'a/b')).toBe('/courses/groups/a%2Fb');
  });

  it('builds its own links under the base path, ids encoded', () => {
    expect([hrefs.list('/courses'), hrefs.create('/courses')]).toEqual(['/courses', '/courses/new']);
    expect(hrefs.edit('/courses', 'a/b')).toBe('/courses/a%2Fb/edit');
  });
});
