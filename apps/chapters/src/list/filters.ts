// Filters of the chapters listing (#91, board Filtry): their state lives in the URL (@mish/ui useFilterState), so a
// shared link opens the same listing and Back returns the previous filter. This module maps the URL state to the
// `listChapters` query; it is pure, so the rules (what a student may filter by, how "Moje" is built) have unit tests.
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { toUtcDayRange } from '@mish/ui/filter-bar';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import type { ListChaptersParams } from '@mish/api-client/chapters';
import { pageOf, scopeMemory, stateOf } from '@mish/remote-kit/listing';

export { pageOf, states } from '@mish/remote-kit/listing';

export const PAGE_SIZE = 20;

export const scopes = ['all', 'mine', 'mine-drafts'] as const;
export type Scope = (typeof scopes)[number];

export const sorts = ['name', 'updated', 'created'] as const;

/** Query parameters of the listing (English like every URL key, DS-04; they are part of a shared link). */
export const filterSchema = {
  /** `searchText`: the name or the indexed text of a chapter (SRC-007); the listing's one search (#462). */
  q: { kind: 'text' },
  /** Vše / Moje / Moje koncepty: teachers only (#57). */
  scope: { kind: 'enum', values: scopes, defaultValue: 'all' },
  /** Stav: teachers only (a student sees published chapters only, D7); both ticked = no filter (#253). */
  state: { kind: 'values' },
  /** Vlastník: the current owners' `sub` (ownerId), several at once (#253, SRC-021); chosen, it says whose instead of "Moje". */
  owner: { kind: 'values' },
  /** Obsahuje model: the models' ids (`modelId`, exact), several at once = any of them (#253, SRC-021). */
  model: { kind: 'values' },
  from: { kind: 'day' },
  to: { kind: 'day' },
  sort: { kind: 'enum', values: sorts, defaultValue: 'name' },
  /** 1-based page; the API counts from 0. */
  page: { kind: 'value' },
  /**
   * "S problémy" (NAV-010, PV-8): `1` = only the caller's chapters with a problem (`hasIssues=true`, CH-039); the overview's
   * "Zobrazit všechny (N)" links here. Staff only: a student's request never carries it.
   */
  issues: { kind: 'value' },
} as const satisfies FilterSchema;

export type ChapterFilters = FilterValues<typeof filterSchema>;

/** Criteria inside the "Filtry" panel (the count on its button). */
export const panelKeys = ['state', 'owner', 'model', 'from', 'to'] as const;
/**
 * The panel criteria a student has (#253, compact): Vlastník and Obsahuje model. No Stav (D7) and no Upraveno od–do: a
 * student reads published chapters, when a teacher last edited one is the teacher's concern.
 */
export const studentPanelKeys = ['owner', 'model'] as const;

/**
 * The `listChapters` query for the URL state. A student's request never carries the teacher-only filters (scope,
 * state, dates): a draft filter would only show them an empty list (D7), and "Moje" means nothing for a reader.
 * Several owners or models are a repeated parameter, an OR within the filter (SRC-021).
 */
export function listParams(
  values: ChapterFilters,
  viewer: { userId: string | undefined; isTeacher: boolean; isAdmin?: boolean },
  timeZone?: string,
): ListChaptersParams {
  const params: ListChaptersParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  if (values.sort === 'name') Object.assign(params, { sortBy: 'name', sortDir: 'asc' });
  else Object.assign(params, { sortBy: values.sort, sortDir: 'desc' });
  // #391: never more than the API accepts; the listing tells the user when the text was shortened.
  const search = shortenQuery(values.q, MAX_SEARCH_TEXT).text;
  if (search) params.searchText = search;
  if (values.owner.length > 0) params.ownerId = [...values.owner];
  if (values.model.length > 0) params.modelId = [...values.model];
  if (viewer.isTeacher) {
    const range = toUtcDayRange(values.from, values.to, timeZone);
    if (range.from) params.updatedFrom = range.from;
    if (range.to) params.updatedTo = range.to;
    if (values.scope !== 'all' && viewer.userId && values.owner.length === 0) params.ownerId = [viewer.userId];
    const state = values.scope === 'mine-drafts' ? 'draft' : stateOf(values.state);
    if (state) params.state = state;
  }
  if ((viewer.isTeacher || viewer.isAdmin) && values.issues === '1') params.hasIssues = true;
  return params;
}

/** Where the teacher's last Vše / Moje / Moje koncepty choice is kept (on this device, #57). */
export const SCOPE_STORAGE_KEY = 'mish.chapters.scope';

export const { rememberedScope, rememberScope } = scopeMemory('chapters', SCOPE_STORAGE_KEY, scopes);
