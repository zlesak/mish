import { PAGE_MAX as PAGE, useFurtherPages } from '@mish/api-client/further-pages';
import {
  getListCoursesQueryOptions,
  getListGroupsQueryOptions,
  useListCourses,
  useListGroups,
} from '@mish/api-client/courses';

/** Pages read at most (#724): a choice holds up to 1000 items, then it says how many there are. */
const PAGES = 10;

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
  const allGroups = useFurtherPages(g0.data, (page) => getListGroupsQueryOptions({ page, size: PAGE }), {
    maxPages: PAGES,
    enabled: groups,
  });
  const sort = { sortBy: 'name', sortDir: 'asc', ...(admin ? {} : { mine: true }) } as const;
  const c0 = useListCourses({ ...sort, page: 0, size: PAGE }, { query: { enabled: courses } });
  const allCourses = useFurtherPages(c0.data, (page) => getListCoursesQueryOptions({ ...sort, page, size: PAGE }), {
    maxPages: PAGES,
    enabled: courses,
  });
  const items = (list: readonly { id?: string; name?: string | null }[]) =>
    list.flatMap((i) => (i.id ? [{ id: i.id, name: i.name ?? i.id }] : []));
  return {
    groups: items(allGroups.elements).sort((a, b) => a.name.localeCompare(b.name, 'cs')) as readonly ScopeItem[],
    courses: items(allCourses.elements) as readonly ScopeItem[],
    groupsRead: allGroups.read,
    coursesRead: allCourses.read,
  };
}
