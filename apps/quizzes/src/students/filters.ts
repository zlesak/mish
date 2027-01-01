// The state of the table of students in the URL and its `listQuizResultStudents` query (#1000).
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import type { ListQuizResultStudentsParams } from '@mish/api-client/assessment';
import { pageOf } from '@mish/remote-kit/listing';

export { pageOf } from '@mish/remote-kit/listing';

export const PAGE_SIZE = 20;

/** Names A to Z; the latest and the highest first. */
export const sorts = ['userName', 'lastSubmitted', 'bestPercentage', 'lastPercentage'] as const;

export const filterSchema = {
  /** Part of the student's name. */
  q: { kind: 'text' },
  sort: { kind: 'enum', values: sorts, defaultValue: 'userName' },
  /** The group / course as in the overview (PV-5, R87). */
  group: { kind: 'value' },
  course: { kind: 'value' },
  page: { kind: 'value' },
} as const satisfies FilterSchema;

export type StudentFilters = FilterValues<typeof filterSchema>;

export function studentsParams(quizId: string, values: StudentFilters): ListQuizResultStudentsParams {
  const name = shortenQuery(values.q, MAX_SEARCH_TEXT).text;
  return {
    quizId,
    page: pageOf(values) - 1,
    size: PAGE_SIZE,
    sortBy: values.sort,
    sortDir: values.sort === 'userName' ? 'asc' : 'desc',
    ...(name ? { studentName: name } : {}),
    ...(values.group ? { groupId: values.group } : {}),
    ...(values.course ? { courseId: values.course } : {}),
  };
}
