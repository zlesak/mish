import { describe, expect, it } from 'vitest';
import { roles as allRoles, type Role } from '@mish/auth';
import { paths } from '../../src/paths';
import { remoteForPath } from '../../src/remotes';
import { admin, combineParts, composeTour, intro, student, teacher, type TourPart } from '../../src/tour/definitions';

const ids = (roles: Role[]) => composeTour(roles).steps.map((step) => step.id);

describe('the guided tour per role (#456)', () => {
  it('a teacher (who is also a student, D1) gets the intro and the teacher’s steps in the order of the navigation', () => {
    expect(ids(['student', 'teacher'])).toEqual([
      'welcome',
      'nav',
      'account',
      'models',
      'search',
      'chapters',
      'quizzes',
      'groups',
      'courses',
      'sharing',
    ]);
    expect(composeTour(['student', 'teacher']).versions).toEqual({ intro: 1, teacher: 1 });
  });

  it('the teacher’s steps walk Přehled → Modely → Kapitoly → Kvízy → Kurzy (groups before the course) → sharing', () => {
    const pages = composeTour(['teacher']).steps.map((step) => step.route);
    expect(pages).toEqual([
      '/dashboard',
      '/dashboard',
      '/dashboard',
      '/models',
      '/models',
      '/chapters',
      '/quizzes',
      '/courses/groups',
      '/courses',
      '/chapters',
    ]);
  });

  it('a student gets the intro and the student’s steps', () => {
    expect(ids(['student'])).toEqual([
      'welcome',
      'nav',
      'account',
      'myCourses',
      'reading',
      'model3d',
      'quizStart',
      'myResults',
    ]);
    expect(composeTour(['student']).versions).toEqual({ intro: 1, student: 1 });
  });

  it('an administrator gets only the admin’s extras on top, once, without duplicates', () => {
    expect(ids(['student', 'admin'])).toEqual([
      ...intro.steps.map((step) => step.id),
      'adminTasks',
      'adminContent',
      'adminGroups',
    ]);
    expect(ids(['student', 'teacher', 'admin'])).toEqual([
      ...ids(['teacher']),
      'adminTasks',
      'adminContent',
      'adminGroups',
    ]);
    expect(ids(['admin'])).toEqual(ids(['student', 'admin']));
    expect(composeTour(['student', 'teacher', 'admin']).versions).toEqual({ intro: 1, teacher: 1, admin: 2 });
    for (const roles of [['student'], ['teacher'], ['student', 'admin'], ['student', 'teacher', 'admin']] as Role[][]) {
      const list = ids(roles);
      expect(new Set(list).size, roles.join('+')).toBe(list.length);
    }
  });

  it('a combined tour drops a step a later part repeats (the first one stays) and keeps every part’s version', () => {
    // A role's own tour may repeat the intro's steps (a standalone admin tour would): combined, each is there once.
    const standaloneAdmin: TourPart = { id: 'admin', version: 2, steps: [...intro.steps, ...admin.steps] };
    const combined = combineParts([intro, teacher, standaloneAdmin]);
    expect(combined.steps.map((step) => step.id)).toEqual([
      ...ids(['teacher']),
      'adminTasks',
      'adminContent',
      'adminGroups',
    ]);
    expect(combined.versions).toEqual({ intro: 1, teacher: 1, admin: 2 });
  });

  it('every part has a version and every step a page of the app, a hyphenated target and a "Zkusit" on the same module', () => {
    const shellPages = new Set<string>(Object.values(paths));
    for (const part of [intro, teacher, student, admin]) {
      expect(Number.isInteger(part.version) && part.version > 0, part.id).toBe(true);
      for (const step of part.steps) {
        if (step.route) expect(shellPages.has(step.route) || remoteForPath(step.route), step.id).toBeTruthy();
        if (step.target) expect(step.target, step.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        if (step.tryHref) expect(remoteForPath(step.tryHref), step.id).toBe(remoteForPath(step.route ?? ''));
      }
    }
    expect(allRoles).toEqual(['student', 'teacher', 'admin']);
  });
});
