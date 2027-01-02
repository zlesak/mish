import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths, pathRoles } from '../../src/paths';
import { links } from '../../src/dashboard/links';

// The shell must not import a remote's route list (MF-02, MF-03), so the overview repeats the templates it links to.
// This reads the remotes' own route files as text and pins every template used here against them.
const apps = path.resolve(import.meta.dirname, '../../..');
const routes = (remote: string) => readFileSync(path.join(apps, remote, 'src/routes.ts'), 'utf8');

describe('links of the overview into the remotes (R54)', () => {
  it('every template exists in the route list of the remote it points to', () => {
    const chapters = routes('chapters');
    expect(chapters).toContain("detail: { path: ':chapterId'");
    expect(chapters).toContain("edit: { path: ':chapterId/edit'");
    expect(chapters).toContain("create: { path: 'new'");
    expect(chapters).toContain("SUBCHAPTER_PARAM = 'subchapter'");
    // #381: the course pages are the remote courses (list, detail, new).
    const courses = routes('courses');
    expect(courses).toContain("list: { path: '' }");
    expect(courses).toContain("detail: { path: ':courseId'");
    expect(courses).toContain("create: { path: 'new'");
    expect(courses).toContain("edit: { path: ':courseId/edit'");
    expect(courses).toContain("group: { path: 'groups/:groupId'");
    const quizzes = routes('quizzes');
    expect(quizzes).toContain("detail: { path: ':quizId'");
    expect(quizzes).toContain("attempt: { path: ':quizId/attempt'");
    expect(quizzes).toContain("edit: { path: ':quizId/edit'");
    expect(quizzes).toContain("overview: { path: ':quizId/results'");
    expect(quizzes).toContain("create: { path: 'new'");
    expect(quizzes).toContain("results: { path: 'results' }");
    expect(quizzes).toContain("result: { path: 'results/:resultId'");
    // NAV-010 (PV-8): the filter "S problémy" of both listings (`?issues=1`, their filters.ts).
    const filters = (remote: string) => readFileSync(path.join(apps, remote, 'src/list/filters.ts'), 'utf8');
    for (const remote of ['chapters', 'quizzes'])
      expect(filters(remote), remote).toContain("issues: { kind: 'value' }");
    expect(routes('models')).toContain("create: { path: 'new'");
    expect(routes('models')).toContain("detail: { path: ':modelId'");
  });

  it('builds the links of the design, with ids and subchapters encoded', () => {
    expect(links.chapter('c1', 'sub-3')).toBe('/chapters/c1?subchapter=sub-3');
    expect(links.chapter('c1')).toBe('/chapters/c1');
    expect(links.chapter('a/b', 'x y')).toBe('/chapters/a%2Fb?subchapter=x%20y');
    expect(links.editChapter('c1')).toBe('/chapters/c1/edit');
    expect(links.quiz('q1')).toBe('/quizzes/q1');
    expect(links.attempt('q1')).toBe('/quizzes/q1/attempt');
    expect(links.editQuiz('q1')).toBe('/quizzes/q1/edit');
    expect(links.quizResults('q1')).toBe('/quizzes/q1/results');
    expect(links.result('r1')).toBe('/quizzes/results/r1');
    expect(links.course('k1')).toBe('/courses/k1');
    expect(links.course('a/b')).toBe('/courses/a%2Fb');
    expect([links.editCourse('k1'), links.group('a/b')]).toEqual(['/courses/k1/edit', '/courses/groups/a%2Fb']);
    expect([links.courses, links.newCourse]).toEqual(['/courses', '/courses/new']);
    expect([links.quizIssues, links.chapterIssues]).toEqual(['/quizzes?issues=1', '/chapters?issues=1']);
    expect([links.newestChapters, links.newestQuizzes]).toEqual(['/chapters?sort=updated', '/quizzes?sort=updated']);
    expect([links.myChapterDrafts, links.myQuizDrafts]).toEqual([
      '/chapters?scope=mine-drafts&sort=updated',
      '/quizzes?scope=mine-drafts&sort=updated',
    ]);
    expect(links.model('m1')).toBe('/models/m1');
    expect(links.model('a/b')).toBe('/models/a%2Fb');
    expect([links.newChapter, links.newModel, links.newQuiz]).toEqual(['/chapters/new', '/models/new', '/quizzes/new']);
  });

  it('R54: the overview is a shell page of its own for every signed-in user; the landing page stays public', () => {
    expect(paths.dashboard).toBe('/dashboard');
    expect(paths.landing).toBe('/');
    expect(pathRoles[paths.dashboard]).toBe('student');
    expect(Object.keys(pathRoles)).not.toContain(paths.landing);
  });
});
