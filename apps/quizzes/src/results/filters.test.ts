import { describe, expect, it } from 'vitest';
import { listParams, pageOf, panelKeys, studentPanelKeys, type ResultFilters } from './filters';

const none: ResultFilters = {
  hledat: '',
  kviz: [],
  kapitola: [],
  student: [],
  skupina: '',
  kurz: '',
  od: '',
  do: '',
  razeni: 'created',
  strana: '',
};

describe('the results listing query', () => {
  it('the default is page 0 of 20, the newest first', () => {
    expect(listParams(none, { isTeacher: false })).toEqual({ page: 0, size: 20, sortBy: 'created', sortDir: 'desc' });
  });

  it('sorting by score is best first, by quiz or student name A to Z (#91)', () => {
    expect(listParams({ ...none, razeni: 'percentage' }, { isTeacher: true })).toMatchObject({
      sortBy: 'percentage',
      sortDir: 'desc',
    });
    expect(listParams({ ...none, razeni: 'name' }, { isTeacher: false })).toMatchObject({
      sortBy: 'name',
      sortDir: 'asc',
    });
    expect(listParams({ ...none, razeni: 'userName' }, { isTeacher: true })).toMatchObject({
      sortBy: 'userName',
      sortDir: 'asc',
    });
  });

  it('quiz, chapter, name and the day range go to the API; the day is the user day in UTC', () => {
    const params = listParams(
      { ...none, hledat: ' kosti ', kviz: ['q1'], kapitola: ['c1'], od: '2026-11-26', do: '2026-11-27' },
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
    const student = listParams({ ...none, student: ['bart-sub'], razeni: 'userName' }, { isTeacher: false });
    expect(student).not.toHaveProperty('userId');
    expect(student).toMatchObject({ sortBy: 'created', sortDir: 'desc' });
  });

  it('SRC-021 (#253): several quizzes, chapters and students are repeated parameters', () => {
    expect(
      listParams({ ...none, kviz: ['q1', 'q2'], kapitola: ['c1', 'c2'], student: ['b', 'e'] }, { isTeacher: true }),
    ).toMatchObject({ quizId: ['q1', 'q2'], chapterId: ['c1', 'c2'], userId: ['b', 'e'] });
  });

  it('a page that is not a positive integer is page 1', () => {
    expect(pageOf({ strana: '3' })).toBe(3);
    for (const bad of ['', '0', '-1', '2.5', 'x']) expect(pageOf({ strana: bad })).toBe(1);
  });

  it('PV-5 (R87): Skupina and Kurz are the teacher’s groupId and courseId; a student’s link carrying them is ignored', () => {
    expect(listParams({ ...none, skupina: 'g1', kurz: 'k1' }, { isTeacher: true })).toMatchObject({
      groupId: 'g1',
      courseId: 'k1',
    });
    const student = listParams({ ...none, skupina: 'g1', kurz: 'k1' }, { isTeacher: false });
    expect(student).not.toHaveProperty('groupId');
    expect(student).not.toHaveProperty('courseId');
    expect(listParams(none, { isTeacher: true })).not.toHaveProperty('groupId');
  });

  it('PV-5: Skupina and Kurz count in the teacher’s "Filtry" panel, not in the student’s', () => {
    expect(panelKeys).toEqual(expect.arrayContaining(['skupina', 'kurz']));
    expect(studentPanelKeys).not.toContain('skupina');
    expect(studentPanelKeys).not.toContain('kurz');
  });
});
