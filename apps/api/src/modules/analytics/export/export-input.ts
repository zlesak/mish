import { z } from 'zod';
import type { Filter } from 'mongodb';
import { err, ok, type AppError, type LearningStatement, type Result } from '@mish/service-kit';

/** analytics.yaml LearningExportInput: the shape (a wrong shape is 400 REQUEST_INVALID via ZodBody). */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const learningExportInputSchema = z.strictObject({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  quizId: id.optional(),
  chapterId: id.optional(),
});
export type LearningExportInput = z.infer<typeof learningExportInputSchema>;

/** R80: at most 13 months, the raw retention (AN-003: 395 days) – a longer period would only promise data that is gone. */
export const MAX_EXPORT_MONTHS = 13;

/** What the job gets in its payload: the period and the filter, nothing else (never a key, never a user). */
export interface ExportScope {
  readonly from: string;
  readonly to: string;
  readonly quizId?: string;
  readonly chapterId?: string;
}

/** Minutes east of UTC of an ISO 8601 date-time's own offset (`Z` = 0). */
function offsetMinutes(iso: string): number {
  const m = /([+-])(\d{2}):?(\d{2})?$/.exec(iso);
  if (m === null || iso.endsWith('Z') || iso.endsWith('z')) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** The wall-clock time a bound names (its local date and time in its own offset), as a UTC-based number. */
const wallClock = (iso: string): number => new Date(iso).getTime() + offsetMinutes(iso) * 60_000;

/** Adds calendar months to a wall-clock time; a day the target month lacks becomes its last day (31 Jan + 1 = 28 Feb). */
function addMonths(wall: number, months: number): number {
  const d = new Date(wall);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/**
 * The checks the shape cannot make (422 VALIDATION_FAILED, analytics.yaml): `from` < `to`, the period at most 13
 * calendar months, and at most one filter (a quiz *or* a chapter, LearningExportInput).
 *
 * The months are counted on the wall clock each bound names in its own offset, not on UTC instants (DEVCR-AN-9
 * MINOR-1): a Czech admin asking for 1 Oct 2026 00:00+02:00 … 1 Nov 2027 00:00+01:00 means exactly 13 months, though
 * the instants are 13 months and one hour apart (summer to winter time). A day the end month lacks is clamped to its
 * last day, so 31 Jan + 13 months ends on 28 Feb, never 3 Mar.
 */
export function validateExportInput(input: LearningExportInput): Result<ExportScope, AppError> {
  const from = new Date(input.from);
  const to = new Date(input.to);
  const errors: { pointer: string; code: string }[] = [];
  if (from.getTime() >= to.getTime()) errors.push({ pointer: '/to', code: 'PERIOD_EMPTY' });
  else if (wallClock(input.to) > addMonths(wallClock(input.from), MAX_EXPORT_MONTHS))
    errors.push({ pointer: '/to', code: 'PERIOD_TOO_LONG' });
  if (input.quizId !== undefined && input.chapterId !== undefined)
    errors.push({ pointer: '/chapterId', code: 'ONE_FILTER_ONLY' });
  if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
  return ok({
    from: from.toISOString(),
    to: to.toISOString(),
    ...(input.quizId === undefined ? {} : { quizId: input.quizId }),
    ...(input.chapterId === undefined ? {} : { chapterId: input.chapterId }),
  });
}

/**
 * The statements of a scope: `ts` in [from, to), and the quiz's or chapter's records (by context), without any record
 * of a learner who objected (AN-052, ADR 0008 R74: the objection covers the research export like the aggregates).
 * `objectors` is the full list (`objectors()` of exclusions.ts, which fails rather than cut it).
 */
export function scopeFilter(scope: ExportScope, objectors: readonly string[]): Filter<LearningStatement> {
  return {
    ts: { $gte: new Date(scope.from), $lt: new Date(scope.to) },
    k: { $nin: [...objectors] },
    ...(scope.quizId === undefined ? {} : { 'c.quizId': scope.quizId }),
    ...(scope.chapterId === undefined ? {} : { 'c.chapterId': scope.chapterId }),
  };
}
