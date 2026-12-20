import { describe, expect, it } from 'vitest';
import { listQuizResultsQueryNameMax } from '../src/generated/assessment.zod';
import {
  listChaptersQueryCreatorNameMax,
  listChaptersQueryModelNameMax,
  listChaptersQueryNameMax,
} from '../src/generated/chapters.zod';
import { listCoursesQueryNameMax, listGroupsQueryNameMax } from '../src/generated/courses.zod';
import {
  listModelsQueryCreatorNameMax,
  listModelsQueryNameMax,
  listModelsQuerySearchTextMax,
} from '../src/generated/models.zod';
import {
  listQuizzesQueryCreatorNameMax,
  listQuizzesQueryNameMax,
  listQuizzesQuerySearchTextMax,
} from '../src/generated/quizzes.zod';
import { listUsersQueryQMax, searchStudentsQueryQMax, searchTeachersQueryQMax } from '../src/generated/users.zod';
import { MAX_CONTENT_QUERY, MAX_SEARCH_TEXT, MAX_USER_QUERY, shortenQuery } from '../src/index';

const words = (n: number) => Array.from({ length: n }, (_, i) => `slovo${i}`).join(' ');

// zlesak/mish#391 moved here from apps/chapters in #409: the models and quizzes listings use it too.
describe('shortenQuery (#391, #409)', () => {
  it('the limits are the contract maxLengths (common.yaml SearchText of every listing, search.yaml q)', () => {
    // The constants are defined as listChapters searchText and searchChapters q; the values are the API's (#391).
    expect(MAX_SEARCH_TEXT).toBe(200);
    expect(MAX_CONTENT_QUERY).toBe(500);
    expect(MAX_SEARCH_TEXT).toBe(listModelsQuerySearchTextMax);
    expect(MAX_SEARCH_TEXT).toBe(listQuizzesQuerySearchTextMax);
  });

  it('#415: the person searches share one limit (users.yaml q of listUsers, searchStudents, searchTeachers)', () => {
    expect(MAX_USER_QUERY).toBe(100);
    expect(MAX_USER_QUERY).toBe(listUsersQueryQMax);
    expect(MAX_USER_QUERY).toBe(searchStudentsQueryQMax);
    expect(MAX_USER_QUERY).toBe(searchTeachersQueryQMax);
  });

  it('#414: the name filters share the limit of the search text (common.yaml QueryText)', () => {
    for (const max of [
      listChaptersQueryNameMax,
      listChaptersQueryCreatorNameMax,
      listChaptersQueryModelNameMax,
      listModelsQueryNameMax,
      listModelsQueryCreatorNameMax,
      listQuizzesQueryNameMax,
      listQuizzesQueryCreatorNameMax,
      listQuizResultsQueryNameMax,
      listCoursesQueryNameMax,
      listGroupsQueryNameMax,
    ])
      expect(max).toBe(MAX_SEARCH_TEXT);
  });

  it('trims whitespace (SRC-013); a query within the limit is kept whole, also exactly at it', () => {
    expect(shortenQuery('  mozek  ', 10)).toEqual({ text: 'mozek', shortened: false });
    expect(shortenQuery('x'.repeat(200), 200)).toEqual({ text: 'x'.repeat(200), shortened: false });
    // 201 with a trailing space: the trimmed text fits, nothing is shortened.
    expect(shortenQuery(`${'x'.repeat(200)} `, 200)).toEqual({ text: 'x'.repeat(200), shortened: false });
    expect(shortenQuery('   ', 200)).toEqual({ text: '', shortened: false });
  });

  it('a longer query is cut at the last whole word within the limit', () => {
    const text = words(40);
    const { text: cut, shortened } = shortenQuery(text, 200);
    expect(shortened).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(text.startsWith(cut)).toBe(true);
    expect(text[cut.length]).toBe(' ');
    expect(cut.endsWith(' ')).toBe(false);
  });

  it('a word ending exactly at the limit stays whole', () => {
    expect(shortenQuery(`${'a'.repeat(100)} ${'b'.repeat(99)} c`, 200)).toEqual({
      text: `${'a'.repeat(100)} ${'b'.repeat(99)}`,
      shortened: true,
    });
  });

  it('one very long word (or a first word over half the limit long) is cut hard at the limit', () => {
    expect(shortenQuery('x'.repeat(250), 200)).toEqual({ text: 'x'.repeat(200), shortened: true });
    expect(shortenQuery(`ab ${'x'.repeat(250)}`, 200)).toEqual({ text: `ab ${'x'.repeat(197)}`, shortened: true });
  });

  it('a hard cut never leaves half of a surrogate pair', () => {
    const { text } = shortenQuery(`${'x'.repeat(199)}😀😀`, 200);
    expect(text).toBe('x'.repeat(199));
    expect(/[\uD800-\uDFFF]/.test(text)).toBe(false);
  });
});
