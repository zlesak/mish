import { useListCourses, useListGroups } from '@mish/api-client/courses';

/** The API's largest page (`Size` maximum). */
const PAGE = 100;

export interface ScopeItem {
  readonly id: string;
  readonly name: string;
}

/**
 * The groups and courses a teacher may narrow results by (PV-5, R87): her own groups (the API lists nothing else, Q14 B)
 * and the courses she owns (`mine`; the admin any). A teacher owns at most 200 of each (`MAX_GROUPS_PER_OWNER`,
 * `MAX_COURSES_PER_OWNER`), so two pages of the largest size hold all of them; the second is asked only when the first
 * says there is more. An admin's lists are the first 200 by name: another id still works from a link (shown by id).
 * One hook for the panel, the chips and the overview, so they share the query cache.
 */
export function useScopeLists({
  admin,
  groups = true,
  courses = true,
}: {
  admin: boolean;
  groups?: boolean;
  courses?: boolean;
}): { groups: readonly ScopeItem[]; courses: readonly ScopeItem[] } {
  const g0 = useListGroups({ page: 0, size: PAGE }, { query: { enabled: groups } });
  const g1 = useListGroups({ page: 1, size: PAGE }, { query: { enabled: groups && (g0.data?.total ?? 0) > PAGE } });
  const sort = { sortBy: 'name', sortDir: 'asc', ...(admin ? {} : { mine: true }) } as const;
  const c0 = useListCourses({ ...sort, page: 0, size: PAGE }, { query: { enabled: courses } });
  const c1 = useListCourses(
    { ...sort, page: 1, size: PAGE },
    { query: { enabled: courses && (c0.data?.total ?? 0) > PAGE } },
  );
  const items = (lists: readonly ({ elements?: readonly { id?: string; name?: string | null }[] } | undefined)[]) =>
    lists.flatMap((l) => l?.elements ?? []).flatMap((i) => (i.id ? [{ id: i.id, name: i.name ?? i.id }] : []));
  return {
    groups: items([g0.data, g1.data]).sort((a, b) => a.name.localeCompare(b.name, 'cs')),
    courses: items([c0.data, c1.data]),
  };
}
