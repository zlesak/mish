// Search and filter of the groups listing, as the other listings: the state lives in the URL, and this maps it to the
// `listGroups` query. The API sorts the groups itself, so this listing has no "Řadit".
import type { FilterSchema, FilterValues } from '@mish/ui/filter-bar';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import type { ListGroupsParams } from '@mish/api-client/courses';
import { pageOf } from '@mish/remote-kit/listing';

export const PAGE_SIZE = 20;

export const filterSchema = {
  /** `name`: part of the group name. */
  q: { kind: 'text' },
  /** Zdroj: founded here or brought from Moodle. */
  source: { kind: 'enum', values: ['', 'manual', 'moodle'], defaultValue: '' },
  /** 1-based page; the API counts from 0. */
  page: { kind: 'value' },
} as const satisfies FilterSchema;

export type GroupFilters = FilterValues<typeof filterSchema>;

export const panelKeys = ['source'] as const;

export function listParams(values: GroupFilters): ListGroupsParams {
  const params: ListGroupsParams = { page: pageOf(values) - 1, size: PAGE_SIZE };
  const name = shortenQuery(values.q, MAX_SEARCH_TEXT).text;
  if (name) params.name = name;
  if (values.source) params.source = values.source;
  return params;
}
