// The learning records of reading as a pure function (CH-036, AN-010, AN-011, AN-012): the 30-minute edge to the
// millisecond and "really added". The transaction, the flag and the roles over HTTP are in reading.test.ts.
import { describe, expect, it } from 'vitest';
import type { Principal, Role } from '@mish/service-kit';
import { CHAPTER_OPEN_DEDUP_MS, isLearner, readingRecords } from '../../../../src/modules/chapters/reading/learning';

const now = new Date('2026-01-15T10:00:00.000Z');
const row = (agoMs: number, read: string[] = []) => ({
  lastVisited: new Date(now.getTime() - agoMs),
  readSubchapterIds: read,
});
const verbs = (r: ReturnType<typeof readingRecords>) => r.map((x) => `${x.v} ${x.o.t} ${x.o.id}`);

describe('readingRecords (CH-036)', () => {
  it('AN-010: no progress yet or the last visit older than 30 min → experienced; exactly 30 min ago → nothing', () => {
    const after = row(0);
    expect(verbs(readingRecords(null, after, 'ch-1', 'h1', now))).toEqual(['experienced chapter ch-1']);
    expect(readingRecords(row(CHAPTER_OPEN_DEDUP_MS), after, 'ch-1', 'h1', now)).toEqual([]);
    expect(verbs(readingRecords(row(CHAPTER_OPEN_DEDUP_MS + 1), after, 'ch-1', 'h1', now))).toEqual([
      'experienced chapter ch-1',
    ]);
    expect(CHAPTER_OPEN_DEDUP_MS).toBe(30 * 60_000);
  });

  it('AN-011: completed only when the write added the subchapter; with its chapter as parent and context', () => {
    const r = readingRecords(row(1000, ['h1']), row(0, ['h1', 'h2']), 'ch-1', 'h2', now);
    expect(r).toEqual([
      { v: 'completed', o: { t: 'subchapter', id: 'h2', p: 'ch-1' }, c: { chapterId: 'ch-1' }, ts: now },
    ]);
    expect(readingRecords(row(1000, ['h2']), row(0, ['h2']), 'ch-1', 'h2', now)).toEqual([]);
    expect(readingRecords(row(1000, ['h1']), row(0, ['h1']), 'ch-1', 'h2', now)).toEqual([]);
    expect(verbs(readingRecords(null, row(0, ['h2']), 'ch-1', 'h2', now))).toEqual([
      'experienced chapter ch-1',
      'completed subchapter h2',
    ]);
  });

  it('AN-012: a learner is a student without teacher and admin', () => {
    const p = (...roles: Role[]): Principal => ({ sub: 's', roles: new Set(roles) });
    expect(isLearner(p('student'))).toBe(true);
    for (const roles of [['student', 'teacher'], ['student', 'admin'], ['teacher'], ['admin'], []] as Role[][]) {
      expect(isLearner(p(...roles))).toBe(false);
    }
  });
});
