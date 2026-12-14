// Filters of the results listing (#56, #91, board Filtry): their state lives in the URL (@mish/ui useFilterState), so a
// shared link or the link from the overview opens the same listing. This module maps the URL state to the
// `listQuizResults` query; it is pure, so the rules (what a student may filter by, the sort directions) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { toUtcDayRange } from '@mish/ui/filter-bar';
import type { ListQuizResultsParams } from '@mish/api-client/assessment';

export const PAGE_SIZE = 20;

/** Sorting by the name of the student is for teachers: a student's list holds only their own results. */
export const sorts = ['created', 'percentage', 'name', 'userName'] as const;
export type Sort = (typeof sorts)[number];

/** Query parameters of the listing (Czech, they are part of a shared link). */
export const filterSchema = {
  /** Part of the quiz name (`name`, case-insensitive). */
  hledat: { kind: 'text' },
  /** Quizzes: their ids (`quizId`), several at once (#253, SRC-021). */
  kviz: { kind: 'values' },
  /** Chapters of the quiz at the time of the attempt: their ids (`chapterId`, R46), several at once (#253). */
  kapitola: { kind: 'values' },
  /** Students (`userId`, the `sub`), several at once: teachers only (#253). */
  student: { kind: 'values' },
  /** A group of the teacher (`groupId`, PV-5, R87): only its current members' results; teachers only. */
  skupina: { kind: 'value' },
  /** A course the teacher owns (`courseId`, PV-5, R87): only the students it is granted to; teachers only. */
  kurz: { kind: 'value' },
  od: { kind: 'day' },
  do: { kind: 'day' },
  razeni: { kind: 'enum', values: sorts, defaultValue: 'created' },
  /** 1-based page; the API counts from 0. */
  strana: { kind: 'value' },
} as const satisfies FilterSchema;

export type ResultFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button); a student has no Student criterion. */
export const panelKeys = ['kviz', 'kapitola', 'student', 'skupina', 'kurz', 'od', 'do'] as const;
export const studentPanelKeys = ['kviz', 'kapitola', 'od', 'do'] as const;

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf(values: Pick<ResultFilters, 'strana'>): number {
  const page = Number(values.strana);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * The `listQuizResults` query for the URL state. Newest and best first, quiz and student names A to Z. A student's
 * request never carries `userId`, `groupId`, `courseId` or the sort by student (the API would answer an empty list or ignore it, and the
 * criterion does not exist for them).
 */
export function listParams(
  values: ResultFilters,
  viewer: { isTeacher: boolean },
  timeZone?: string,
): ListQuizResultsParams {
  const params: ListQuizResultsParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  const sort: Sort = values.razeni === 'userName' && !viewer.isTeacher ? 'created' : values.razeni;
  params.sortBy = sort;
  params.sortDir = sort === 'name' || sort === 'userName' ? 'asc' : 'desc';
  const search = values.hledat.trim();
  if (search) params.name = search;
  if (values.kviz.length > 0) params.quizId = [...values.kviz];
  if (values.kapitola.length > 0) params.chapterId = [...values.kapitola];
  if (viewer.isTeacher && values.student.length > 0) params.userId = [...values.student];
  // PV-5 (R87): the API narrows to the group / course and refuses another teacher's (404 / 403).
  if (viewer.isTeacher && values.skupina) params.groupId = values.skupina;
  if (viewer.isTeacher && values.kurz) params.courseId = values.kurz;
  const range = toUtcDayRange(values.od, values.do, timeZone);
  if (range.from) params.createdFrom = range.from;
  if (range.to) params.createdTo = range.to;
  return params;
}
