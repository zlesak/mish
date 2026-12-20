import { describe, expect, it } from 'vitest';
import { listParams, pageOf, panelKeys, studentPanelKeys, type ResultFilters } from '../../src/results/filters';

const none: ResultFilters = {
  q: '',
  quiz: [],
  chapter: [],
  student: [],
  group: '',
  course: '',
  from: '',
  to: '',
  sort: 'created',
  page: '',
};

describe('the results listing query', () => {
  it('the default is page 0 of 20, the newest first', () => {
    expect(listParams(none, { isTeacher: false })).toEqual({ page: 0, size: 20, sortBy: 'created', sortDir: 'desc' });
  });

  it('sorting by score is best first, by quiz or student name A to Z (#91)', () => {
    expect(listParams({ ...none, sort: 'percentage' }, { isTeacher: true })).toMatchObject({
      sortBy: 'percentage',
      sortDir: 'desc',
    });
    expect(listParams({ ...none, sort: 'name' }, { isTeacher: false })).toMatchObject({
      sortBy: 'name',
      sortDir: 'asc',
    });
    expect(listParams({ ...none, sort: 'userName' }, { isTeacher: true })).toMatchObject({
      sortBy: 'userName',
      sortDir: 'asc',
    });
  });

  it('#409: the quiz name filter is never over the API limit of 200 (queryText(200)); cut after the last whole word', () => {
    const long = `${'a'.repeat(150)} ${'b'.repeat(49)} ccc`;
    expect(listParams({ ...none, q: long }, { isTeacher: false }).name).toBe(`${'a'.repeat(150)} ${'b'.repeat(49)}`);
    expect(listParams({ ...none, q: `${'x'.repeat(200)} ` }, { isTeacher: false }).name).toBe('x'.repeat(200));
  });

  it('quiz, chapter, name and the day range go to the API; the day is the user day in UTC', () => {
    const params = listParams(
      { ...none, q: ' kosti ', quiz: ['q1'], chapter: ['c1'], from: '2026-11-26', to: '2026-11-27' },
      { isTeacher: false },
      'Europe/Prague',
    );
    expect(params).toMatchObject({
      name: 'kosti',
      quizId: ['q1'],
      chapterId: ['c1'],
      createdFrom: '2026-11-25T23:00:00.000Z',
      createdTo: '2026-11-27T22:59:59.999Z',
    });
  });

  it("#56: the student filter and the sort by student are the teacher's; a student's link carrying them is ignored", () => {
    expect(listParams({ ...none, student: ['bart-sub'] }, { isTeacher: true })).toMatchObject({ userId: ['bart-sub'] });
    const student = listParams({ ...none, student: ['bart-sub'], sort: 'userName' }, { isTeacher: false });
    expect(student).not.toHaveProperty('userId');
    expect(student).toMatchObject({ sortBy: 'created', sortDir: 'desc' });
  });

  it('SRC-021 (#253): several quizzes, chapters and students are repeated parameters', () => {
    expect(
      listParams({ ...none, quiz: ['q1', 'q2'], chapter: ['c1', 'c2'], student: ['b', 'e'] }, { isTeacher: true }),
    ).toMatchObject({ quizId: ['q1', 'q2'], chapterId: ['c1', 'c2'], userId: ['b', 'e'] });
  });

  it('a page that is not a positive integer is page 1', () => {
    expect(pageOf({ page: '3' })).toBe(3);
    for (const bad of ['', '0', '-1', '2.5', 'x']) expect(pageOf({ page: bad })).toBe(1);
  });

  it('PV-5 (R87): Skupina and Kurz are the teacher’s groupId and courseId; a student’s link carrying them is ignored', () => {
    expect(listParams({ ...none, group: 'g1', course: 'k1' }, { isTeacher: true })).toMatchObject({
      groupId: 'g1',
      courseId: 'k1',
    });
    const student = listParams({ ...none, group: 'g1', course: 'k1' }, { isTeacher: false });
    expect(student).not.toHaveProperty('groupId');
    expect(student).not.toHaveProperty('courseId');
    expect(listParams(none, { isTeacher: true })).not.toHaveProperty('groupId');
  });

  it('PV-5: Skupina and Kurz count in the teacher’s "Filtry" panel, not in the student’s', () => {
    expect(panelKeys).toEqual(expect.arrayContaining(['group', 'course']));
    expect(studentPanelKeys).not.toContain('group');
    expect(studentPanelKeys).not.toContain('course');
  });
});
