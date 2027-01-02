import type { Filter } from 'mongodb';
import { normalizeSearchText } from '@mish/content';
import { dateRange } from '../../shared/list-query';
import { literalRegex } from '../../shared/query-text';
import { IN_USE, NOT_IN_USE, type ListQuery, type ModelDocument } from './model';

/** The filter of listModels: the access filter of the matrix and what the query string narrows it by. */
export function modelFilter(
  query: ListQuery,
  access: Filter<ModelDocument>,
  seesUsage: boolean,
): Filter<ModelDocument> {
  const where: Filter<ModelDocument>[] = [access];
  for (const text of [query.name, query.searchText]) {
    const key = normalizeSearchText(text ?? '');
    if (key) where.push({ nameKey: { $regex: literalRegex(key) } });
  }
  if (query.state !== undefined) where.push({ state: query.state });
  if (query.creatorId !== undefined) where.push({ creatorId: { $in: query.creatorId } });
  // model.yaml: a case- and accent-insensitive part of the author's name (`creatorNameKey`), literal like the
  // chapters filter (DEVCR-M2-9 MINOR-3).
  const creatorName = normalizeSearchText(query.creatorName ?? '');
  if (creatorName) where.push({ creatorNameKey: { $regex: literalRegex(creatorName) } });
  if (query.ownerId !== undefined) where.push({ ownerId: { $in: query.ownerId } });
  const created = dateRange(query.createdFrom, query.createdTo);
  if (created !== undefined) where.push({ created });
  const updated = dateRange(query.updatedFrom, query.updatedTo);
  if (updated !== undefined) where.push({ updated });
  // Filter Použití: teachers and admins only (model.read-usage); a student's parameter is ignored (model.yaml).
  if (query.inUse !== undefined && seesUsage) where.push(query.inUse === 'true' ? IN_USE : NOT_IN_USE);
  return { $and: where };
}
