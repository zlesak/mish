import type { Filter } from 'mongodb';
import { normalizeSearchText } from '@mish/content';
import { dateRange } from '../../shared/list-query';
import { literalRegex } from '../../shared/query-text';
import { type ListQuery, type QuizDocument } from './quiz';

/**
 * The filters of listQuizzes that do not depend on who asks (the access filter is separate), shared by the plain list and
 * the `hasIssues` list so both read the same query string the same way. SRC-009 + SRC-008: the name only, literal, case-
 * and diacritic-insensitive; `name` and `searchText` both apply.
 */
export function listConditions(query: ListQuery): Filter<QuizDocument>[] {
  const and: Filter<QuizDocument>[] = [];
  for (const text of [query.name, query.searchText]) {
    const key = normalizeSearchText(text ?? '');
    if (key !== '') and.push({ nameKey: { $regex: literalRegex(key) } });
  }
  if (query.creatorId !== undefined) and.push({ creatorId: { $in: query.creatorId } });
  const creator = normalizeSearchText(query.creatorName ?? '');
  if (creator !== '') and.push({ creatorNameKey: { $regex: literalRegex(creator) } });
  if (query.ownerId !== undefined) and.push({ ownerId: { $in: query.ownerId } });
  if (query.state !== undefined) and.push({ state: query.state });
  if (query.chapterId !== undefined) and.push({ chapterId: { $in: query.chapterId } });
  // The same `modelIds` as the model's usage (R27): the models of the quiz's texture questions.
  if (query.modelId !== undefined) and.push({ modelIds: { $in: query.modelId } });
  const created = dateRange(query.createdFrom, query.createdTo);
  if (created !== undefined) and.push({ created });
  const updated = dateRange(query.updatedFrom, query.updatedTo);
  if (updated !== undefined) and.push({ updated });
  return and;
}
