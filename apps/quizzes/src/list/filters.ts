// Filters of the quizzes listing (#91, board Filtry): their state lives in the URL (@mish/ui useFilterState), so a
// shared link opens the same listing and Back returns the previous filter. This module maps the URL state to the
// `listQuizzes` query; it is pure, so the rules (what a student may filter by, how "Moje" is built) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { toUtcDayRange } from '@mish/ui/filter-bar';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import type { ListQuizzesParams } from '@mish/api-client/quizzes';

export const PAGE_SIZE = 20;

export const scopes = ['all', 'mine', 'mine-drafts'] as const;
export type Scope = (typeof scopes)[number];

/** Chapters offered by "Kapitola": the published ones, which every reader may open (a quiz links to those). */
export const CHAPTER_OPTIONS = { state: 'published', sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

export const sorts = ['name', 'updated', 'created'] as const;

/** Query parameters of the listing (English like every URL key, DS-04; they are part of a shared link). */
export const filterSchema = {
  /** `searchText`: the name only (the search module does not index quizzes, PLAN M3 §1 #24). */
  q: { kind: 'text' },
  /** Vše / Moje / Moje koncepty: teachers only (#57). */
  scope: { kind: 'enum', values: scopes, defaultValue: 'all' },
  /** Stav: teachers and admins only (a student sees published quizzes only, D7); both ticked = no filter (#253). */
  state: { kind: 'values' },
  /** Autor: the authors' `sub` (creatorId), several at once (#253, SRC-021). */
  author: { kind: 'values' },
  /** Kapitola: the chapters' ids (`chapterId`, exact, R46), several at once = any of them (#253, SRC-021). */
  chapter: { kind: 'values' },
  from: { kind: 'day' },
  to: { kind: 'day' },
  sort: { kind: 'enum', values: sorts, defaultValue: 'name' },
  /** 1-based page; the API counts from 0. */
  page: { kind: 'value' },
  /**
   * "S problémy" (NAV-010, PV-8): `1` = only the caller's quizzes with a problem (`hasIssues=true`, QZ-049); the overview's
   * "Zobrazit všechny (N)" links here. Staff only: a student's request never carries it.
   */
  issues: { kind: 'value' },
} as const satisfies FilterSchema;

export type QuizFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button). */
export const panelKeys = ['state', 'author', 'chapter', 'from', 'to'] as const;
/**
 * The panel criteria a student has (#253, compact): Autor and Kapitola. No Stav (D7; an admin sees drafts too, R49,
 * and has it) and no Upraveno od–do (when a teacher last edited a quiz is the staff's concern).
 */
export const studentPanelKeys = ['author', 'chapter'] as const;

export const states = ['published', 'draft'] as const;

/** One state from the Stav ticks: none or both ticked (or values from an edited URL) = no state filter. */
export function stateOf(values: readonly string[]): (typeof states)[number] | undefined {
  const known = states.filter((s) => values.includes(s));
  return known.length === 1 ? known[0] : undefined;
}

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf(values: Pick<QuizFilters, 'page'>): number {
  const page = Number(values.page);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * The `listQuizzes` query for the URL state. A student's request never carries the teacher-only filters (scope,
 * state): a draft filter would only show them an empty list (D7), and "Moje" means nothing for a reader. The server
 * hides drafts from a student whatever the request says (e2e kvizy-vypis checks it from the UI); this keeps the request
 * honest.
 */
export function listParams(
  values: QuizFilters,
  viewer: { userId: string | undefined; isTeacher: boolean; isAdmin?: boolean },
  timeZone?: string,
): ListQuizzesParams {
  const params: ListQuizzesParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  if (values.sort === 'name') Object.assign(params, { sortBy: 'name', sortDir: 'asc' });
  else Object.assign(params, { sortBy: values.sort, sortDir: 'desc' });
  // #409 (as chapters, #391): never more than the API accepts; the listing tells the user when the text was shortened.
  const search = shortenQuery(values.q, MAX_SEARCH_TEXT).text;
  if (search) params.searchText = search;
  if (values.author.length > 0) params.creatorId = [...values.author];
  if (values.chapter.length > 0) params.chapterId = [...values.chapter];
  // Vše / Moje / Moje koncepty is the teacher's (#57); Stav and the dates are for whoever sees drafts, an admin too (R49).
  if (viewer.isTeacher && values.scope !== 'all' && viewer.userId) params.ownerId = viewer.userId;
  if (viewer.isTeacher || viewer.isAdmin) {
    const range = toUtcDayRange(values.from, values.to, timeZone);
    if (range.from) params.updatedFrom = range.from;
    if (range.to) params.updatedTo = range.to;
    const state = viewer.isTeacher && values.scope === 'mine-drafts' ? 'draft' : stateOf(values.state);
    if (state) params.state = state;
    if (values.issues === '1') params.hasIssues = true;
  }
  return params;
}

/** Where the teacher's last Vše / Moje / Moje koncepty choice is kept (on this device, #57). */
export const SCOPE_STORAGE_KEY = 'mish.quizzes.scope';

export function rememberedScope(storage: Pick<Storage, 'getItem'> | undefined): Scope | undefined {
  try {
    const value = storage?.getItem(SCOPE_STORAGE_KEY);
    return (scopes as readonly string[]).includes(value ?? '') ? (value as Scope) : undefined;
  } catch (error) {
    // Storage blocked (private mode, policy): the listing simply starts with "Vše".
    console.warn('[quizzes] the remembered scope cannot be read', (error as Error | undefined)?.name);
    return undefined;
  }
}

export function rememberScope(storage: Pick<Storage, 'setItem'> | undefined, scope: Scope): void {
  try {
    storage?.setItem(SCOPE_STORAGE_KEY, scope);
  } catch (error) {
    // Not remembered; the choice still applies to this listing.
    console.warn('[quizzes] the scope cannot be remembered', (error as Error | undefined)?.name);
  }
}
