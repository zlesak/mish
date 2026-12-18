// Filters of the models listing (#91, board Filtry): their state lives in the URL (@mish/ui useFilterState), so a
// shared link opens the same listing and Back returns the previous filter. This module maps the URL state to the
// `listModels` query; it is pure, so the rules (what a student may filter by, how "Moje" is built) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { toUtcDayRange } from '@mish/ui/filter-bar';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import type { ListModelsParams } from '@mish/api-client/models';

export const PAGE_SIZE = 20;

export const scopes = ['all', 'mine', 'mine-drafts'] as const;
export type Scope = (typeof scopes)[number];

export const sorts = ['name', 'updated', 'created'] as const;

/** Query parameters of the listing (English like every URL key, DS-04; they are part of a shared link). */
export const filterSchema = {
  q: { kind: 'text' },
  /** Vše / Moje / Moje koncepty: teachers only (#57). */
  scope: { kind: 'enum', values: scopes, defaultValue: 'all' },
  /** Stav: teachers only (a student sees published models only, D7); both ticked = no filter (#253). */
  state: { kind: 'values' },
  /** Autor: the authors' `sub` (creatorId), several at once (#253, SRC-021). */
  author: { kind: 'values' },
  /** Použití: teachers only (model.read-usage). */
  usage: { kind: 'enum', values: ['', 'used', 'unused'], defaultValue: '' },
  from: { kind: 'day' },
  to: { kind: 'day' },
  sort: { kind: 'enum', values: sorts, defaultValue: 'name' },
  /** 1-based page; the API counts from 0. */
  page: { kind: 'value' },
} as const satisfies FilterSchema;

export type ModelFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button). */
export const panelKeys = ['state', 'author', 'usage', 'from', 'to'] as const;
/** A student's panel (#253, compact): Autor only; Stav, Použití and Upraveno od–do are the teachers' concern. */
export const studentPanelKeys = ['author'] as const;

export const states = ['published', 'draft'] as const;

/** One state from the Stav ticks: none or both ticked (or values from an edited URL) = no state filter. */
export function stateOf(values: readonly string[]): (typeof states)[number] | undefined {
  const known = states.filter((s) => values.includes(s));
  return known.length === 1 ? known[0] : undefined;
}

/** 1-based page number from the URL; anything else is page 1. */
export function pageOf(values: Pick<ModelFilters, 'page'>): number {
  const page = Number(values.page);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * The `listModels` query for the URL state. A student's request never carries the teacher-only filters (scope,
 * state, usage, dates): the server would ignore `inUse` for them anyway, and a draft filter would only show an empty
 * list. Several authors are a repeated parameter, an OR (SRC-021).
 */
export function listParams(
  values: ModelFilters,
  viewer: { userId: string | undefined; isTeacher: boolean },
  timeZone?: string,
): ListModelsParams {
  const params: ListModelsParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  if (values.sort === 'name') Object.assign(params, { sortBy: 'name', sortDir: 'asc' });
  else Object.assign(params, { sortBy: values.sort, sortDir: 'desc' });
  // #409 (as chapters, #391): never more than the API accepts; the listing tells the user when the text was shortened.
  const search = shortenQuery(values.q, MAX_SEARCH_TEXT).text;
  if (search) params.searchText = search;
  if (values.author.length > 0) params.creatorId = [...values.author];
  if (viewer.isTeacher) {
    const range = toUtcDayRange(values.from, values.to, timeZone);
    if (range.from) params.updatedFrom = range.from;
    if (range.to) params.updatedTo = range.to;
    if (values.scope !== 'all' && viewer.userId) params.ownerId = viewer.userId;
    const state = values.scope === 'mine-drafts' ? 'draft' : stateOf(values.state);
    if (state) params.state = state;
    if (values.usage) params.inUse = values.usage === 'used';
  }
  return params;
}

/** Where the teacher's last Vše / Moje / Moje koncepty choice is kept (on this device, #57). */
export const SCOPE_STORAGE_KEY = 'mish.models.scope';

export function rememberedScope(storage: Pick<Storage, 'getItem'> | undefined): Scope | undefined {
  try {
    const value = storage?.getItem(SCOPE_STORAGE_KEY);
    return (scopes as readonly string[]).includes(value ?? '') ? (value as Scope) : undefined;
  } catch (error) {
    // Storage blocked (private mode, policy): the listing simply starts with "Vše".
    console.warn('[models] the remembered scope cannot be read', (error as Error | undefined)?.name);
    return undefined;
  }
}

export function rememberScope(storage: Pick<Storage, 'setItem'> | undefined, scope: Scope): void {
  try {
    storage?.setItem(SCOPE_STORAGE_KEY, scope);
  } catch (error) {
    // Not remembered; the choice still applies to this listing.
    console.warn('[models] the scope cannot be remembered', (error as Error | undefined)?.name);
  }
}
