import type { Db, Document } from 'mongodb';
import { objectors } from '../exclusions';
import { STATEMENTS_COLLECTION } from '../statements';

/** The records the summary reads: the partial index `chapter_opened` (migration 20270102000100) holds only these. */
export const CHAPTER_OPENED = { v: 'experienced', 'o.t': 'chapter' } as const;

export function openersPipeline(from: Date, minStudents: number, excluded: readonly string[]): Document[] {
  return [
    {
      $match: {
        ts: { $gte: from },
        ...CHAPTER_OPENED,
        ...(excluded.length > 0 ? { k: { $nin: [...excluded] } } : {}),
      },
    },
    { $group: { _id: { c: '$o.id', k: '$k' } } },
    { $group: { _id: '$_id.c', students: { $sum: 1 } } },
    { $match: { students: { $gte: minStudents } } },
  ];
}

/**
 * Distinct students who opened each chapter since `from`, from the learning records (AN-010), only chapters with at
 * least `minStudents`. Students with an objection are left out (AN-052). The reading progress is not read: it is shown
 * only to its student (ADR 0007 R56).
 */
export async function chapterOpeners(
  db: Db,
  from: Date,
  minStudents: number,
): Promise<{ chapterId: string; students: number }[]> {
  const rows = await db
    .collection(STATEMENTS_COLLECTION)
    .aggregate<{ _id: string; students: number }>(openersPipeline(from, minStudents, await objectors(db)), {
      allowDiskUse: true,
    })
    .toArray();
  return rows.map((r) => ({ chapterId: r._id, students: r.students }));
}
