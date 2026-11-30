// Filters of the quizzes listing (#91, board Filtry): their state lives in the URL (@mish/ui useFilterState), so a
// shared link opens the same listing and Back returns the previous filter. This module maps the URL state to the
// `listQuizzes` query; it is pure, so the rules (what a student may filter by, how "Moje" is built) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { toUtcDayRange } from '@mish/ui/filter-bar';
import type { ListQuizzesParams } from '@mish/api-client/quizzes';

export const PAGE_SIZE = 20;

export const scopes = ['all', 'mine', 'mine-drafts'] as const;
export type Scope = (typeof scopes)[number];

/** Chapters offered by "Kapitola": the published ones, which every reader may open (a quiz links to those). */
export const CHAPTER_OPTIONS = { state: 'published', sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

export const sorts = ['name', 'updated', 'created'] as const;

/** Query parameters of the listing (Czech, they are part of a shared link). */
export const filterSchema = {
  /** `searchText`: the name only (the search module does not index quizzes, PLAN M3 §1 #24). */
  hledat: { kind: 'text' },
  /** Vše / Moje / Moje koncepty: teachers only (#57). */
  rozsah: { kind: 'enum', values: scopes, defaultValue: 'all' },
  /** Stav: teachers only (a student sees published quizzes only, D7). */
  stav: { kind: 'enum', values: ['', 'draft', 'published'], defaultValue: '' },
  /** Autor: the author's `sub` (creatorId). */
  autor: { kind: 'value' },
  /** Kapitola: the chapter's id (`chapterId`, exact, R46). */
  kapitola: { kind: 'value' },
  od: { kind: 'day' },
  do: { kind: 'day' },
  razeni: { kind: 'enum', values: sorts, defaultValue: 'name' },
  /** 1-based page; the API counts from 0. */
  strana: { kind: 'value' },
} as const satisfies FilterSchema;

export type QuizFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button). */
export const panelKeys = ['stav', 'autor', 'kapitola', 'od', 'do'] as const;
/** The panel criteria a student has (no Stav, D7; an admin sees drafts too, R49, and has it). */
export const studentPanelKeys = ['autor', 'kapitola', 'od', 'do'] as const;

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf(values: Pick<QuizFilters, 'strana'>): number {
  const page = Number(values.strana);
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
  if (values.razeni === 'name') Object.assign(params, { sortBy: 'name', sortDir: 'asc' });
  else Object.assign(params, { sortBy: values.razeni, sortDir: 'desc' });
  const search = values.hledat.trim();
  if (search) params.searchText = search;
  if (values.autor) params.creatorId = values.autor;
  if (values.kapitola) params.chapterId = values.kapitola;
  const range = toUtcDayRange(values.od, values.do, timeZone);
  if (range.from) params.updatedFrom = range.from;
  if (range.to) params.updatedTo = range.to;
  // Vše / Moje / Moje koncepty is the teacher's (#57); the Stav filter is for whoever sees drafts, an admin too (R49).
  if (viewer.isTeacher && values.rozsah !== 'all' && viewer.userId) params.ownerId = viewer.userId;
  if (viewer.isTeacher || viewer.isAdmin) {
    if (viewer.isTeacher && values.rozsah === 'mine-drafts') params.state = 'draft';
    else if (values.stav) params.state = values.stav;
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
