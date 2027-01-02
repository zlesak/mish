import type { Db } from 'mongodb';
import { objectors } from '../exclusions';
import { STATEMENTS_COLLECTION } from '../statements';

/**
 * Distinct students who opened each chapter since `from`, from the learning records (AN-010), only chapters with at
 * least `minStudents`, most first. Students with an objection are left out (AN-052). The reading progress is not read:
 * it is shown only to its student (ADR 0007 R56).
 */
export async function chapterOpeners(
  db: Db,
  from: Date,
  minStudents: number,
  limit: number,
): Promise<{ chapterId: string; students: number }[]> {
  const excluded = await objectors(db);
  const rows = await db
    .collection(STATEMENTS_COLLECTION)
    .aggregate<{ _id: string; students: number }>(
      [
        {
          $match: {
            ts: { $gte: from },
            v: 'experienced',
            'o.t': 'chapter',
            ...(excluded.length > 0 ? { k: { $nin: excluded } } : {}),
          },
        },
        { $group: { _id: { c: '$o.id', k: '$k' } } },
        { $group: { _id: '$_id.c', students: { $sum: 1 } } },
        { $match: { students: { $gte: minStudents } } },
        { $sort: { students: -1, _id: 1 } },
        { $limit: limit },
      ],
      { allowDiskUse: true },
    )
    .toArray();
  return rows.map((r) => ({ chapterId: r._id, students: r.students }));
}
