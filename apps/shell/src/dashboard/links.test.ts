import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths, pathRoles } from '../paths';
import { links } from './links';

// The shell must not import a remote's route list (MF-02, MF-03), so the overview repeats the templates it links to.
// This reads the remotes' own route files as text and pins every template used here against them.
const apps = path.resolve(import.meta.dirname, '../../..');
const routes = (remote: string) => readFileSync(path.join(apps, remote, 'src/routes.ts'), 'utf8');

describe('links of the overview into the remotes (R54)', () => {
  it('every template exists in the route list of the remote it points to', () => {
    const chapters = routes('chapters');
    expect(chapters).toContain("detail: { path: ':chapterId'");
    expect(chapters).toContain("edit: { path: ':chapterId/upravit'");
    expect(chapters).toContain("create: { path: 'novy'");
    expect(chapters).toContain("SUBCHAPTER_PARAM = 'podkapitola'");
    expect(chapters).toContain("courses: { path: 'kurzy' }");
    expect(chapters).toContain("course: { path: 'kurzy/:courseId'");
    expect(chapters).toContain("courseCreate: { path: 'kurzy/novy'");
    const quizzes = routes('quizzes');
    expect(quizzes).toContain("detail: { path: ':quizId'");
    expect(quizzes).toContain("attempt: { path: ':quizId/pokus'");
    expect(quizzes).toContain("edit: { path: ':quizId/upravit'");
    expect(quizzes).toContain("overview: { path: ':quizId/vysledky'");
    expect(quizzes).toContain("create: { path: 'novy'");
    expect(quizzes).toContain("results: { path: 'vysledky' }");
    expect(quizzes).toContain("result: { path: 'vysledky/:resultId'");
    // NAV-010 (PV-8): the filter "S problémy" of both listings (`?problemy=1`, their filters.ts).
    const filters = (remote: string) => readFileSync(path.join(apps, remote, 'src/list/filters.ts'), 'utf8');
    for (const remote of ['chapters', 'quizzes'])
      expect(filters(remote), remote).toContain("problemy: { kind: 'value' }");
    expect(routes('models')).toContain("create: { path: 'novy'");
    expect(routes('models')).toContain("detail: { path: ':modelId'");
  });

  it('builds the links of the design, with ids and subchapters encoded', () => {
    expect(links.chapter('c1', 'sub-3')).toBe('/chapters/c1?podkapitola=sub-3');
    expect(links.chapter('c1')).toBe('/chapters/c1');
    expect(links.chapter('a/b', 'x y')).toBe('/chapters/a%2Fb?podkapitola=x%20y');
    expect(links.editChapter('c1')).toBe('/chapters/c1/upravit');
    expect(links.quiz('q1')).toBe('/quizzes/q1');
    expect(links.attempt('q1')).toBe('/quizzes/q1/pokus');
    expect(links.editQuiz('q1')).toBe('/quizzes/q1/upravit');
    expect(links.quizResults('q1')).toBe('/quizzes/q1/vysledky');
    expect(links.result('r1')).toBe('/quizzes/vysledky/r1');
    expect(links.course('k1')).toBe('/chapters/kurzy/k1');
    expect(links.course('a/b')).toBe('/chapters/kurzy/a%2Fb');
    expect([links.courses, links.newCourse]).toEqual(['/chapters/kurzy', '/chapters/kurzy/novy']);
    expect([links.quizIssues, links.chapterIssues]).toEqual(['/quizzes?problemy=1', '/chapters?problemy=1']);
    expect(links.model('m1')).toBe('/models/m1');
    expect(links.model('a/b')).toBe('/models/a%2Fb');
    expect([links.newChapter, links.newModel, links.newQuiz]).toEqual([
      '/chapters/novy',
      '/models/novy',
      '/quizzes/novy',
    ]);
  });

  it('R54: the overview is a shell page of its own for every signed-in user; the landing page stays public', () => {
    expect(paths.dashboard).toBe('/prehled');
    expect(paths.landing).toBe('/');
    expect(pathRoles[paths.dashboard]).toBe('student');
    expect(Object.keys(pathRoles)).not.toContain(paths.landing);
  });
});
