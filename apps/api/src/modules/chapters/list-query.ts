import type { Filter } from 'mongodb';
import { normalizeSearchText } from '@mish/content';
import { dateRange } from '../../shared/list-query';
import { literalRegex } from '../../shared/query-text';
import { type ChapterDocument, type ListQuery } from './chapter';

/** What the filter of listChapters takes besides the query string: what the service found out for this request. */
export interface ChapterFilterFacts {
  /** The access filter of the matrix. */
  readonly access: Filter<ChapterDocument>;
  /** SRC-026 (R101): only this user's own chapters and the ones shared with them. */
  readonly sharedWith?: string;
  /** The chapters whose indexed text matches `searchText`; undefined = there is nothing to search for. */
  readonly textIds?: readonly string[];
  /** The models `modelName` matches; undefined = there is no name to match. */
  readonly namedModelIds?: readonly string[];
}

export function chapterFilter(query: ListQuery, facts: ChapterFilterFacts): Filter<ChapterDocument> {
  const and: Filter<ChapterDocument>[] = [facts.access];
  // SRC-026 (R101): the course editor's picker – the caller's own chapters and the ones shared with her.
  if (facts.sharedWith !== undefined)
    and.push({ $or: [{ ownerId: facts.sharedWith }, { 'collaborators.userId': facts.sharedWith }] });
  and.push(...textConditions(query, facts.textIds), ...fieldConditions(query, facts.namedModelIds));
  return and.length === 1 ? and[0]! : { $and: and };
}

function textConditions(query: ListQuery, textIds: readonly string[] | undefined): Filter<ChapterDocument>[] {
  const and: Filter<ChapterDocument>[] = [];
  // `name` and `searchText` both given = both apply (AND), neither silently wins (DEVCR-M2-5 NIT4).
  // SRC-008: every name is matched on its stored folded key, the typed text folded the same way and then escaped.
  const name = normalizeSearchText(query.name ?? '');
  if (name) and.push({ nameKey: { $regex: literalRegex(name) } });
  // SRC-007, R26: `searchText` = the name contains it (here, at once) OR the indexed text contains every word of it
  // (the `search` projection, after its consumer ran, AS-05). The ids come without authorization; the access filter
  // and the other filters still apply to them.
  if (textIds !== undefined) {
    const searchKey = normalizeSearchText(query.searchText?.trim() ?? '');
    and.push({ $or: [{ nameKey: { $regex: literalRegex(searchKey) } }, { _id: { $in: [...textIds] } }] });
  }
  return and;
}

function fieldConditions(query: ListQuery, namedModelIds: readonly string[] | undefined): Filter<ChapterDocument>[] {
  const and: Filter<ChapterDocument>[] = [];
  if (query.creatorId !== undefined) and.push({ creatorId: { $in: query.creatorId } });
  const creatorName = normalizeSearchText(query.creatorName ?? '');
  if (creatorName) and.push({ creatorNameKey: { $regex: literalRegex(creatorName) } });
  if (query.ownerId !== undefined) and.push({ ownerId: { $in: query.ownerId } });
  if (query.state !== undefined) and.push({ state: query.state });
  if (query.modelId !== undefined) and.push({ modelIds: { $in: query.modelId } });
  // CH-039 (PV-8): the stored projection; the caller's filter is then chapter.list-issues' alone (the controller).
  if (query.hasIssues === true) and.push({ issueCount: { $gt: 0 } });
  if (namedModelIds !== undefined) and.push({ modelIds: { $in: [...namedModelIds] } });
  const created = dateRange(query.createdFrom, query.createdTo);
  if (created !== undefined) and.push({ created });
  const updated = dateRange(query.updatedFrom, query.updatedTo);
  if (updated !== undefined) and.push({ updated });
  return and;
}
