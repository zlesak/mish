import type { Filter } from 'mongodb';
import { normalizeSearchText } from '@mish/content';
import { dateRange } from '../../shared/list-query';
import { literalRegex } from '../../shared/query-text';
import { type ResultDocument } from './attempt';
import { type ResultListQuery } from './results.service';

/**
 * The filter of listQuizResults. `access` is what the caller may read; `students` = the group / course filter already
 * decided by ResultScope (PV-5, ASM-067): it is ANDed with `access`, never in place of it, so it only narrows.
 * `learnersOnly` (#395) is ANDed the same way.
 */
export function resultsFilter(
  query: ResultListQuery,
  access: Filter<ResultDocument>,
  students: readonly string[] | undefined,
): Filter<ResultDocument> {
  const and: Filter<ResultDocument>[] = [access];
  if (query.quizId !== undefined) and.push({ quizId: { $in: query.quizId } });
  if (query.chapterId !== undefined) and.push({ chapterId: { $in: query.chapterId } });
  if (query.userId !== undefined) and.push({ userId: { $in: query.userId } });
  if (students !== undefined) and.push({ userId: { $in: [...students] } });
  // #395: the stored mark of the attempt (`learner`, #383), the same as overview(); it never leaves the server. No
  // index of its own: it rides on the access / quiz / user index scans, and staff trials are the rare case.
  if (query.learnersOnly) and.push({ learner: true });
  const name = normalizeSearchText(query.name ?? '');
  if (name) and.push({ nameKey: { $regex: literalRegex(name) } });
  const created = dateRange(query.createdFrom, query.createdTo);
  if (created !== undefined) and.push({ created });
  return and.length === 1 ? and[0]! : { $and: and };
}
