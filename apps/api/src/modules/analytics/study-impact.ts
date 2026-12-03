import type { Db } from 'mongodb';
import { STATEMENTS_COLLECTION } from './statements';

/** AN-029: a group is compared only with at least this many students, both groups or neither. */
export const STUDY_MIN_STUDENTS = 5;
/** The share of the chapter's subchapters finished before the attempt that makes a student a "reader". */
export const READER_THRESHOLD = 0.8;
/** Width of the band the average is rounded down to (DEVCR-AN-1 R2-M1, difference attack). */
export const AVERAGE_BAND = 5;

export interface StudyGroup {
  count: number;
  average: number;
}

export interface QuizStudyImpact {
  quizId: string;
  chapterId: string | null;
  threshold: number;
  readers: StudyGroup | null;
  others: StudyGroup | null;
}

interface FirstAttempt {
  _id: string;
  start: Date | null;
  end: Date;
  score: number;
}

/** The lower bound of the 5-point band (70 = 70-75 %); 100 % is the band 95 (the contract's PercentBand ends there). */
export function percentBand(average: number): number {
  return Math.min(100 - AVERAGE_BAND, Math.floor(average / AVERAGE_BAND) * AVERAGE_BAND);
}

/**
 * Study and result (R75 point 4, AN-029). For each student's FIRST attempt of the quiz that was finished (the lowest
 * attempt number with a `completed` record): `readers` finished at least READER_THRESHOLD of the chapter's current
 * subchapters before that attempt started (first `subchapter completed` record earlier than the start), `others` did
 * not. Only when both groups reach STUDY_MIN_STUDENTS; otherwise both are null. The averages come as bands (the teacher
 * knows each first attempt, R49: from an exact mean and count they could find who is in the group). Students with an
 * objection are left out of both groups (AN-052). A quiz without a chapter, or a chapter without subchapters, cannot be
 * compared. The attempt's start is the `attempted` record of the same attempt number; without it the end minus the
 * duration is used, and without that the end (the attempt then counts only reading that was finished before its end).
 */
export async function quizStudyImpact(
  db: Db,
  quizId: string,
  chapterId: string | null,
  subchapterIds: readonly string[],
  excluded: readonly string[],
): Promise<QuizStudyImpact> {
  const none: QuizStudyImpact = { quizId, chapterId, threshold: READER_THRESHOLD, readers: null, others: null };
  if (chapterId === null || subchapterIds.length === 0) return none;
  const statements = db.collection(STATEMENTS_COLLECTION);
  const not = excluded.length > 0 ? { k: { $nin: [...excluded] } } : {};
  const attempts = await statements
    .aggregate<FirstAttempt>([
      { $match: { 'c.quizId': quizId, 'o.t': 'quiz', v: { $in: ['attempted', 'completed'] }, ...not } },
      {
        $group: {
          _id: { k: '$k', a: '$c.attempt' },
          start: { $min: { $cond: [{ $eq: ['$v', 'attempted'] }, '$ts', null] } },
          end: { $max: { $cond: [{ $eq: ['$v', 'completed'] }, '$ts', null] } },
          duration: { $max: { $cond: [{ $eq: ['$v', 'completed'] }, '$r.durationMs', null] } },
          score: { $max: { $cond: [{ $eq: ['$v', 'completed'] }, '$r.score', null] } },
        },
      },
      // Finished attempts only; the lowest number is the student's first.
      { $match: { end: { $ne: null }, score: { $ne: null }, '_id.a': { $ne: null } } },
      { $sort: { '_id.k': 1, '_id.a': 1 } },
      {
        $group: {
          _id: '$_id.k',
          start: { $first: '$start' },
          end: { $first: '$end' },
          duration: { $first: '$duration' },
          score: { $first: '$score' },
        },
      },
    ])
    .toArray();
  if (attempts.length < 2 * STUDY_MIN_STUDENTS) return none;

  const startOf = (a: FirstAttempt & { duration?: number | null }): number =>
    a.start !== null ? a.start.getTime() : a.end.getTime() - (typeof a.duration === 'number' ? a.duration : 0);
  const finished = await statements
    .aggregate<{ _id: { k: string; s: string }; ts: Date }>([
      {
        $match: {
          'o.t': 'subchapter',
          'o.p': chapterId,
          v: 'completed',
          k: { $in: attempts.map((a) => a._id) },
        },
      },
      { $group: { _id: { k: '$k', s: '$o.id' }, ts: { $min: '$ts' } } },
    ])
    .toArray();
  // The outline is filtered here, not in the query: `o.id $in` made the planner walk the `{o.id, v}` index across every
  // chapter's subchapters (200 000 keys over 1 M statements); the chapter's own index is `{o.p, o.t}`.
  const current = new Set(subchapterIds);
  const readBefore = new Map<string, number[]>();
  for (const f of finished) {
    if (!current.has(f._id.s)) continue;
    const list = readBefore.get(f._id.k) ?? [];
    list.push(f.ts.getTime());
    readBefore.set(f._id.k, list);
  }

  const readers: number[] = [];
  const others: number[] = [];
  for (const a of attempts) {
    const start = startOf(a as FirstAttempt & { duration?: number | null });
    const done = (readBefore.get(a._id) ?? []).filter((ts) => ts < start).length;
    (done / subchapterIds.length >= READER_THRESHOLD ? readers : others).push(a.score * 100);
  }
  if (readers.length < STUDY_MIN_STUDENTS || others.length < STUDY_MIN_STUDENTS) return none;
  const group = (scores: number[]): StudyGroup => ({
    count: scores.length,
    average: percentBand(scores.reduce((sum, s) => sum + s, 0) / scores.length),
  });
  return { ...none, readers: group(readers), others: group(others) };
}
