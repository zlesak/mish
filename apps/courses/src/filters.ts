// Filters of the course listing (#449, as the chapters' listing #91): their state lives in the URL (@mish/ui
// useFilterState), so a shared link opens the same listing and Back returns the previous filter. This module maps the
// URL state to the `listCourses` query; it is pure, so the rules (what a student may filter by, how "Moje kurzy" is
// built) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import type { ListCoursesParams } from '@mish/api-client/courses';

export const PAGE_SIZE = 20;

/**
 * Zobrazit: Moje kurzy / Všechny kurzy, a teacher's (Q10 A). "Moje kurzy" is the default, as before #449, so the plain
 * `/courses` of a teacher is her own courses and `?scope=all` (an old link too) all of them.
 */
export const scopes = ['mine', 'all'] as const;
export type Scope = (typeof scopes)[number];
export const DEFAULT_SCOPE: Scope = 'mine';

export const sorts = ['name', 'updated', 'created'] as const;

/** Query parameters of the listing (English like every URL key, DS-04; they are part of a shared link). */
export const filterSchema = {
  /** `searchText`: part of the course name. */
  q: { kind: 'text' },
  /** Moje kurzy / Všechny kurzy: a teacher only (not an admin, who always sees all, Q10 A). */
  scope: { kind: 'enum', values: scopes, defaultValue: DEFAULT_SCOPE },
  /** Stav: staff only (a student sees published courses only, CRS-030); both ticked = no filter (#253). */
  state: { kind: 'values' },
  sort: { kind: 'enum', values: sorts, defaultValue: 'name' },
  /** 1-based page; the API counts from 0. */
  page: { kind: 'value' },
} as const satisfies FilterSchema;

export type CourseFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button): Stav, staff only. */
export const panelKeys = ['state'] as const;

export const states = ['published', 'draft'] as const;

export interface CourseViewer {
  isTeacher: boolean;
  isAdmin: boolean;
}

/** Staff (a teacher, an admin) manage courses: they see drafts and have Stav. */
export const isStaff = (viewer: CourseViewer): boolean => viewer.isTeacher || viewer.isAdmin;
/** Whether the viewer chooses between "Moje kurzy" and "Všechny kurzy": a teacher who is not an admin. */
export const hasScope = (viewer: CourseViewer): boolean => viewer.isTeacher && !viewer.isAdmin;

/** One state from the Stav ticks: none or both ticked (or values from an edited URL) = no state filter. */
export function stateOf(values: readonly string[]): (typeof states)[number] | undefined {
  const known = states.filter((s) => values.includes(s));
  return known.length === 1 ? known[0] : undefined;
}

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf(values: Pick<CourseFilters, 'page'>): number {
  const page = Number(values.page);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * The `listCourses` query for the URL state. A student asks for "Moje kurzy" (`visible=true`, CRS-030) and never
 * carries the staff filters (scope, state): a draft filter would only show an empty list, "Moje kurzy" of a teacher
 * means nothing for a reader. The server keeps a student's list to published courses with a readable chapter whatever
 * the request says (#449 API tests); this keeps the request honest.
 */
export function listParams(values: CourseFilters, viewer: CourseViewer): ListCoursesParams {
  const params: ListCoursesParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  if (values.sort === 'name') Object.assign(params, { sortBy: 'name', sortDir: 'asc' });
  else Object.assign(params, { sortBy: values.sort, sortDir: 'desc' });
  // #391: never more than the API accepts; the listing tells the user when the text was shortened.
  const search = shortenQuery(values.q, MAX_SEARCH_TEXT).text;
  if (search) params.searchText = search;
  if (!isStaff(viewer)) {
    params.visible = true;
    return params;
  }
  if (hasScope(viewer) && values.scope === 'mine') params.mine = true;
  const state = stateOf(values.state);
  if (state) params.state = state;
  return params;
}

/** Where the teacher's last Moje kurzy / Všechny kurzy choice is kept (on this device, as the chapters' #57). */
export const SCOPE_STORAGE_KEY = 'mish.courses.scope';

export function rememberedScope(storage: Pick<Storage, 'getItem'> | undefined): Scope | undefined {
  try {
    const value = storage?.getItem(SCOPE_STORAGE_KEY);
    return (scopes as readonly string[]).includes(value ?? '') ? (value as Scope) : undefined;
  } catch (error) {
    // Storage blocked (private mode, policy): the listing simply starts with "Moje kurzy".
    console.warn('[courses] the remembered scope cannot be read', (error as Error | undefined)?.name);
    return undefined;
  }
}

export function rememberScope(storage: Pick<Storage, 'setItem'> | undefined, scope: Scope): void {
  try {
    storage?.setItem(SCOPE_STORAGE_KEY, scope);
  } catch (error) {
    // Not remembered; the choice still applies to this listing.
    console.warn('[courses] the scope cannot be remembered', (error as Error | undefined)?.name);
  }
}
