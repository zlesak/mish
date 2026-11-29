// Filters of the chapters listing (#91, board Filtry): their state lives in the URL (@mish/ui useFilterState), so a
// shared link opens the same listing and Back returns the previous filter. This module maps the URL state to the
// `listChapters` query; it is pure, so the rules (what a student may filter by, how "Moje" is built) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { toUtcDayRange } from '@mish/ui/filter-bar';
import type { ListChaptersParams } from '@mish/api-client/chapters';

export const PAGE_SIZE = 20;

export const scopes = ['all', 'mine', 'mine-drafts'] as const;
export type Scope = (typeof scopes)[number];

export const sorts = ['name', 'updated', 'created'] as const;

/** Query parameters of the listing (Czech, they are part of a shared link). */
export const filterSchema = {
  /** `searchText`: the name today, the content once the search module answers it (M2-9, R26). */
  hledat: { kind: 'text' },
  /** Vše / Moje / Moje koncepty: teachers only (#57). */
  rozsah: { kind: 'enum', values: scopes, defaultValue: 'all' },
  /** Stav: teachers only (a student sees published chapters only, D7). */
  stav: { kind: 'enum', values: ['', 'draft', 'published'], defaultValue: '' },
  /** Autor: the author's `sub` (creatorId). */
  autor: { kind: 'value' },
  /** Obsahuje model: the model's id (`modelId`, exact). */
  model: { kind: 'value' },
  od: { kind: 'day' },
  do: { kind: 'day' },
  razeni: { kind: 'enum', values: sorts, defaultValue: 'name' },
  /** 1-based page; the API counts from 0. */
  strana: { kind: 'value' },
} as const satisfies FilterSchema;

export type ChapterFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button). */
export const panelKeys = ['stav', 'autor', 'model', 'od', 'do'] as const;
/** The panel criteria a student has (no Stav, D7). */
export const studentPanelKeys = ['autor', 'model', 'od', 'do'] as const;

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf(values: Pick<ChapterFilters, 'strana'>): number {
  const page = Number(values.strana);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * The `listChapters` query for the URL state. A student's request never carries the teacher-only filters (scope,
 * state): a draft filter would only show them an empty list (D7), and "Moje" means nothing for a reader.
 */
export function listParams(
  values: ChapterFilters,
  viewer: { userId: string | undefined; isTeacher: boolean },
  timeZone?: string,
): ListChaptersParams {
  const params: ListChaptersParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  if (values.razeni === 'name') Object.assign(params, { sortBy: 'name', sortDir: 'asc' });
  else Object.assign(params, { sortBy: values.razeni, sortDir: 'desc' });
  const search = values.hledat.trim();
  if (search) params.searchText = search;
  if (values.autor) params.creatorId = values.autor;
  if (values.model) params.modelId = values.model;
  const range = toUtcDayRange(values.od, values.do, timeZone);
  if (range.from) params.updatedFrom = range.from;
  if (range.to) params.updatedTo = range.to;
  if (viewer.isTeacher) {
    if (values.rozsah !== 'all' && viewer.userId) params.ownerId = viewer.userId;
    if (values.rozsah === 'mine-drafts') params.state = 'draft';
    else if (values.stav) params.state = values.stav;
  }
  return params;
}

/** Where the teacher's last Vše / Moje / Moje koncepty choice is kept (on this device, #57). */
export const SCOPE_STORAGE_KEY = 'mish.chapters.scope';

export function rememberedScope(storage: Pick<Storage, 'getItem'> | undefined): Scope | undefined {
  try {
    const value = storage?.getItem(SCOPE_STORAGE_KEY);
    return (scopes as readonly string[]).includes(value ?? '') ? (value as Scope) : undefined;
  } catch (error) {
    // Storage blocked (private mode, policy): the listing simply starts with "Vše".
    console.warn('[chapters] the remembered scope cannot be read', (error as Error | undefined)?.name);
    return undefined;
  }
}

export function rememberScope(storage: Pick<Storage, 'setItem'> | undefined, scope: Scope): void {
  try {
    storage?.setItem(SCOPE_STORAGE_KEY, scope);
  } catch (error) {
    // Not remembered; the choice still applies to this listing.
    console.warn('[chapters] the scope cannot be remembered', (error as Error | undefined)?.name);
  }
}
