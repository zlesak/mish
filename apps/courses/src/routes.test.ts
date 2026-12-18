import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COURSES_BASE_PATH, courseHref } from '@mish/course-context';
import { CHAPTER_GROUPS_HREF, hrefs, routes } from './routes';

// #381: the reader (remote chapters) links to the course page through @mish/course-context; the course page and the
// access form link back into chapters by path. Remotes never import each other (MF-02), so both sides are pinned here.
describe('links between the remotes courses and chapters', () => {
  it("the reader's link to a course is this remote's course page", () => {
    expect(courseHref('a/b')).toBe(hrefs.detail(COURSES_BASE_PATH, 'a/b'));
    expect(routes.detail.path).toBe(':courseId');
  });

  it('"Založit skupinu" leads to the groups page of the remote chapters', () => {
    const chapters = readFileSync(path.resolve(import.meta.dirname, '../../chapters/src/routes.ts'), 'utf8');
    expect(chapters).toContain("groups: { path: 'groups', role: 'teacher' }");
    expect(CHAPTER_GROUPS_HREF).toBe('/chapters/groups');
  });

  it('builds its own links under the base path, ids encoded', () => {
    expect([hrefs.list('/courses'), hrefs.create('/courses')]).toEqual(['/courses', '/courses/new']);
    expect(hrefs.edit('/courses', 'a/b')).toBe('/courses/a%2Fb/edit');
  });
});
