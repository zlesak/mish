// Learning events of reading (ADR 0008 R71, R72; CH-036, AN-010…AN-012): what a reading-progress write tells the
// `analytics` module, as LearningRecordInput for the kit's LearningEventPublisher. The progress row itself stays
// operational data (ADR 0007 R56 addendum): analytics never reads `chapter_reading`; it gets these records instead,
// decided here from the row before and after the write.
import type { LearningRecordInput, Principal } from '@mish/service-kit';
import type { ReadingDocument } from './reading';

/** AN-010: a chapter counts as opened again only after this long without a visit (per student and chapter). */
export const CHAPTER_OPEN_DEDUP_MS = 30 * 60_000;

/** AN-012: records only for a student who is neither teacher nor admin (a teacher reading their chapter would skew reach). */
export function isLearner(principal: Principal): boolean {
  return principal.roles.has('student') && !principal.roles.has('teacher') && !principal.roles.has('admin');
}

type Row = Pick<ReadingDocument, 'lastVisited' | 'readSubchapterIds'>;

/**
 * The records of one write: `experienced` chapter when there was no progress yet or the last visit is older than 30
 * minutes (AN-010); `completed` subchapter when this write really added it to the read ones (AN-011) – a repeat, a
 * write at the 500 limit or `read: false` adds nothing. `before` is the row as the write's transaction found it.
 */
export function readingRecords(
  before: Row | null,
  after: Row,
  chapterId: string,
  subchapterId: string,
  now: Date,
): LearningRecordInput[] {
  const records: LearningRecordInput[] = [];
  if (before === null || now.getTime() - before.lastVisited.getTime() > CHAPTER_OPEN_DEDUP_MS) {
    records.push({ v: 'experienced', o: { t: 'chapter', id: chapterId }, c: { chapterId }, ts: now });
  }
  const added =
    after.readSubchapterIds.includes(subchapterId) && !(before?.readSubchapterIds ?? []).includes(subchapterId);
  if (added) {
    records.push({
      v: 'completed',
      o: { t: 'subchapter', id: subchapterId, p: chapterId },
      c: { chapterId },
      ts: now,
    });
  }
  return records;
}
