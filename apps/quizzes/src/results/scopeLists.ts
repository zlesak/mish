import { useQueries } from '@tanstack/react-query';
import {
  getListCoursesQueryOptions,
  getListGroupsQueryOptions,
  useListCourses,
  useListGroups,
} from '@mish/api-client/courses';

/** The API's largest page (`Size` maximum). */
const PAGE = 100;
/** Pages read at most (#724): a choice holds up to 1000 items, then it says how many there are. */
const PAGES = 10;

/** The pages after the first, when its answer says there are more. */
const furtherPages = (total = 0) =>
  Array.from({ length: Math.max(0, Math.min(Math.ceil(total / PAGE), PAGES) - 1) }, (_, i) => i + 1);

/** `total` with what was read, for the note of a part shown; nothing while a page is on its way (or failed). */
const readOf = (total: number | undefined, pages: readonly ({ elements?: readonly unknown[] } | undefined)[]) =>
  total !== undefined && pages.every((p) => p !== undefined)
    ? { total, elements: pages.flatMap((p) => p?.elements ?? []) }
    : undefined;

export interface ScopeItem {
  readonly id: string;
  readonly name: string;
}

/**
 * The groups and courses a teacher may narrow results by (PV-5, R87): her own groups (the API lists nothing else, Q14 B)
 * and the courses she owns (`mine`; the admin any). Read page by page (a teacher owns at most 200 of each, an admin sees
 * all), up to 1000: `groupsRead` / `coursesRead` say how many there are. Another id still works from a link (shown by
 * id). One hook for the panel, the chips and the overview, so they share the query cache.
 */
export function useScopeLists({
  admin,
  groups = true,
  courses = true,
}: {
  admin: boolean;
  groups?: boolean;
  courses?: boolean;
}) {
  const g0 = useListGroups({ page: 0, size: PAGE }, { query: { enabled: groups } });
  const moreGroups = useQueries({
    queries: furtherPages(groups ? g0.data?.total : 0).map((page) => getListGroupsQueryOptions({ page, size: PAGE })),
  });
  const sort = { sortBy: 'name', sortDir: 'asc', ...(admin ? {} : { mine: true }) } as const;
  const c0 = useListCourses({ ...sort, page: 0, size: PAGE }, { query: { enabled: courses } });
  const moreCourses = useQueries({
    queries: furtherPages(courses ? c0.data?.total : 0).map((page) =>
      getListCoursesQueryOptions({ ...sort, page, size: PAGE }),
    ),
  });
  const groupPages = [g0.data, ...moreGroups.map((q) => q.data)];
  const coursePages = [c0.data, ...moreCourses.map((q) => q.data)];
  const items = (lists: readonly ({ elements?: readonly { id?: string; name?: string | null }[] } | undefined)[]) =>
    lists.flatMap((l) => l?.elements ?? []).flatMap((i) => (i.id ? [{ id: i.id, name: i.name ?? i.id }] : []));
  return {
    groups: items(groupPages).sort((a, b) => a.name.localeCompare(b.name, 'cs')) as readonly ScopeItem[],
    courses: items(coursePages) as readonly ScopeItem[],
    groupsRead: readOf(g0.data?.total, groupPages),
    coursesRead: readOf(c0.data?.total, coursePages),
  };
}
