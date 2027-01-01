import { describe, expect, it, vi } from 'vitest';
import type { StudentAnswer } from '@mish/api-client/assessment';
import {
  AttemptQueue,
  isExpired,
  loadForQuiz,
  mergeEntries,
  MAX_AGE_MS,
  MAX_ENTRIES,
  MAX_RECORDS,
  memoryStore,
  notCounted,
  queueKey,
  sameAnswer,
  toReplay,
  TOLERANCE_MS,
  type QueueRecord,
} from '../../src/player/localQueue';

const single = (itemId: string): StudentAnswer => ({ type: 'SINGLE_CHOICE', itemId });
const NOW = Date.parse('2026-12-01T10:00:00Z');

function record(over: Partial<QueueRecord> = {}): QueueRecord {
  const userId = over.userId ?? 'bart';
  const attemptId = over.attemptId ?? 'a1';
  const tabId = over.tabId ?? 't1';
  return {
    key: queueKey(userId, attemptId, tabId),
    userId,
    attemptId,
    tabId,
    quizId: 'quiz1',
    deadline: '2026-12-01T10:10:00Z',
    skewMs: 0,
    updatedAt: NOW,
    entries: { q1: { answer: single('i1'), seq: 2 } },
    ...over,
  };
}

// NAV-006: signing out asks about answers that wait, not about what a closed attempt left behind.
describe('a record of an attempt that closed', () => {
  it('is kept and marked, and still goes with the clearing', async () => {
    const store = memoryStore();
    const queue = new AttemptQueue(store, {
      userId: 'u1',
      attemptId: 'a1',
      quizId: 'quiz1',
      tabId: 't1',
      deadline: null,
      skewMs: 0,
    });
    queue.write({ q1: { answer: single('a'), seq: 1 } });
    queue.markClosed();
    await queue.idle();
    expect([...store.records.values()]).toMatchObject([{ closed: true, entries: { q1: { seq: 1 } } }]);
    await queue.clear();
    expect(store.records.size).toBe(0);
    queue.markClosed();
    await queue.idle();
    expect(store.records.size).toBe(0);
  });
});

describe('offline queue of answers (R65)', () => {
  it('ASM-062: replays only answers newer than the server holds, with their own clientSeq', () => {
    const entries = {
      q1: { answer: single('new'), seq: 3 }, // the server has 2: send again as 3
      q2: { answer: single('same'), seq: 4 }, // the server has 4: the response was lost, nothing to send
      q3: { answer: single('old'), seq: 1 }, // another tab saved 5: the newer one wins
      q4: { answer: single('fresh'), seq: 1 }, // the server has nothing
    };
    const saved = [
      { questionId: 'q1', savedSeq: 2, answer: single('x') },
      { questionId: 'q2', savedSeq: 4, answer: single('same') },
      { questionId: 'q3', savedSeq: 5, answer: single('y') },
    ];
    expect(toReplay(entries, saved)).toEqual({
      q1: { answer: single('new'), seq: 3 },
      q4: { answer: single('fresh'), seq: 1 },
    });
  });

  it('ASM-063: a local answer the closed attempt does not hold is not counted; one it holds is', () => {
    const local = [
      { questionId: 'q1', answer: single('a') },
      { questionId: 'q2', answer: { type: 'MATCHING', matches: { l1: 'r1', l2: 'r2' } } as StudentAnswer },
      { questionId: 'q3', answer: single('c') },
    ];
    const server = [
      { questionId: 'q1', answer: single('older') },
      // the same answer with the server's own key order: counted
      { questionId: 'q2', answer: { matches: { l2: 'r2', l1: 'r1' }, type: 'MATCHING' } as StudentAnswer },
    ];
    expect(notCounted(local, server)).toEqual(['q1', 'q3']);
  });

  it('ASM-063 (#250, DEVCR NIT-2): a cleared local answer is never "not counted" – the result is unanswered either way', () => {
    const cleared = (questionId: string) => ({
      questionId,
      answer: { type: 'MULTIPLE_CHOICE', itemIds: [] } as StudentAnswer,
    });
    const local = [cleared('q1'), cleared('q2'), cleared('q3'), { questionId: 'q4', answer: single('a') }];
    const server = [
      { questionId: 'q1', answer: null }, // a result item of an empty answer: answer null
      { questionId: 'q2', answer: { type: 'OPEN_TEXT', text: ' ' } as StudentAnswer }, // empty too (saved answers)
      { questionId: 'q4', answer: null },
    ]; // q3: nothing on the server
    expect(notCounted(local, server)).toEqual(['q4']);
  });

  it('sameAnswer compares values, not key order, and keeps array order (ordering answers)', () => {
    expect(sameAnswer({ type: 'ORDERING', order: ['a', 'b'] }, { order: ['a', 'b'], type: 'ORDERING' })).toBe(true);
    expect(sameAnswer({ type: 'ORDERING', order: ['a', 'b'] }, { type: 'ORDERING', order: ['b', 'a'] })).toBe(false);
    expect(sameAnswer(single('a'), null)).toBe(false);
  });

  it('ASM-064: a record expires after deadline + 15 s on the server clock, or after 24 h', () => {
    const deadline = Date.parse('2026-12-01T10:10:00Z');
    expect(isExpired(record(), deadline + TOLERANCE_MS)).toBe(false);
    expect(isExpired(record(), deadline + TOLERANCE_MS + 1)).toBe(true);
    // the device is 60 s behind the server: the server's time decides
    expect(isExpired(record({ skewMs: 60_000 }), deadline + TOLERANCE_MS - 59_000)).toBe(true);
    expect(isExpired(record({ deadline: null }), NOW + MAX_AGE_MS - 1)).toBe(false);
    expect(isExpired(record({ deadline: null }), NOW + MAX_AGE_MS)).toBe(true);
    expect(isExpired(record({ deadline: 'not a date' }), NOW)).toBe(true);
  });

  it('ASM-064, S9: start-up deletes expired and malformed records of anyone and returns only this user and quiz', async () => {
    const store = memoryStore([
      record(),
      record({ attemptId: 'a2', quizId: 'quiz2' }),
      record({ userId: 'erik', attemptId: 'a3' }),
      record({ attemptId: 'a4', updatedAt: NOW - MAX_AGE_MS - 1 }),
      { ...record({ attemptId: 'a5' }), entries: { q1: { answer: single('x'), seq: -1 } } },
    ]);
    const mine = await loadForQuiz(store, 'bart', 'quiz1', NOW);
    expect(mine.map((r) => r.attemptId)).toEqual(['a1']);
    expect([...store.records.keys()].sort()).toEqual(['bart:a1:t1', 'bart:a2:t1', 'erik:a3:t1']);
  });

  it('ASM-063, ASM-064: past deadline + 15 s a record of this user and quiz is kept for the "not counted" notice, others go', async () => {
    const late = Date.parse('2026-12-01T10:20:00Z');
    const store = memoryStore([
      record(),
      record({ attemptId: 'a2', quizId: 'quiz2' }),
      record({ userId: 'erik', attemptId: 'a3' }),
    ]);
    const mine = await loadForQuiz(store, 'bart', 'quiz1', late);
    expect(mine.map((r) => r.attemptId)).toEqual(['a1']);
    expect([...store.records.keys()]).toEqual(['bart:a1:t1']);
    expect(await loadForQuiz(store, 'bart', 'quiz1', NOW + MAX_AGE_MS)).toEqual([]);
    expect(store.records.size).toBe(0);
  });

  it('DEVCR NIT-4: records with an invalid answer or seq are dropped on read, never replayed', async () => {
    const bad = (attemptId: string, entry: unknown) =>
      ({ ...record({ attemptId }), entries: { q1: entry } }) as unknown as QueueRecord;
    const store = memoryStore([
      bad('n1', { answer: null, seq: 1 }),
      bad('n2', { answer: {}, seq: 1 }),
      bad('n3', { answer: { type: 7 }, seq: 1 }),
      bad('n4', { answer: single('a'), seq: Number.MAX_SAFE_INTEGER + 2 }),
      bad('n5', { answer: single('a'), seq: 1.5 }),
      record({ attemptId: 'ok' }),
    ]);
    const mine = await loadForQuiz(store, 'bart', 'quiz1', NOW);
    expect(mine.map((r) => r.attemptId)).toEqual(['ok']);
    expect([...store.records.keys()]).toEqual(['bart:ok:t1']);
  });

  it('ASM-064: the store is bounded – beyond MAX_RECORDS the oldest go', async () => {
    const many = Array.from({ length: MAX_RECORDS + 3 }, (_, i) =>
      record({ attemptId: `a${i}`, quizId: `quiz${i}`, updatedAt: NOW - i }),
    );
    const store = memoryStore(many);
    await loadForQuiz(store, 'bart', 'quiz1', NOW);
    expect(store.records.size).toBe(MAX_RECORDS);
    expect(store.records.has('bart:a0:t1')).toBe(true);
    expect(store.records.has(`bart:a${MAX_RECORDS + 2}:t1`)).toBe(false);
  });

  it('S9: the record key is the user, the attempt and the tab', async () => {
    const store = memoryStore();
    const queue = new AttemptQueue(store, {
      userId: 'bart',
      attemptId: 'a1',
      tabId: 't1',
      quizId: 'quiz1',
      deadline: null,
      skewMs: 0,
    });
    queue.write({ q1: { answer: single('i1'), seq: 1 } });
    await queue.idle();
    expect([...store.records.keys()]).toEqual(['bart:a1:t1']);
  });

  // A page may be left at any moment: a write that waits for the one before it is never made then.
  it('a write starts at once, also while the one before it is still running', async () => {
    const put = vi.fn<(r: QueueRecord) => Promise<void>>(() => new Promise<void>(() => undefined));
    const queue = new AttemptQueue(
      { ...memoryStore(), put },
      { userId: 'bart', attemptId: 'a1', tabId: 't1', quizId: 'q', deadline: null, skewMs: 0 },
    );
    queue.write({ q2: { answer: single('a'), seq: 1 } });
    queue.write({ q2: { answer: single('a'), seq: 1 }, q4: { answer: single('b'), seq: 1 } });
    // Nothing is awaited: both writes were asked of the store by the time `write` returned.
    expect(put.mock.calls.map(([r]) => Object.keys(r.entries))).toEqual([['q2'], ['q2', 'q4']]);
  });

  it('writes in order: the latest state wins and an empty one deletes the record', async () => {
    const store = memoryStore();
    const put = vi.spyOn(store, 'put');
    const queue = new AttemptQueue(store, {
      userId: 'bart',
      attemptId: 'a1',
      tabId: 't1',
      quizId: 'quiz1',
      deadline: null,
      skewMs: 0,
    });
    queue.write({ q1: { answer: single('a'), seq: 1 } });
    queue.write({ q1: { answer: single('b'), seq: 2 } });
    queue.write({ q1: { answer: single('c'), seq: 3 } });
    await queue.idle();
    expect(put).toHaveBeenCalledTimes(3);
    expect(store.records.get('bart:a1:t1')?.entries).toEqual({ q1: { answer: single('c'), seq: 3 } });
    queue.write({});
    await queue.idle();
    expect(store.records.size).toBe(0);
  });

  it('ASM-064: after clear no late write brings the record back', async () => {
    const store = memoryStore();
    const queue = new AttemptQueue(store, {
      userId: 'bart',
      attemptId: 'a1',
      tabId: 't1',
      quizId: 'quiz1',
      deadline: null,
      skewMs: 0,
    });
    queue.write({ q1: { answer: single('a'), seq: 1 } });
    await queue.clear();
    queue.write({ q1: { answer: single('b'), seq: 2 } });
    await queue.idle();
    expect(store.records.size).toBe(0);
  });

  it('keeps at most MAX_ENTRIES answers and swallows storage errors (the queue is a backup)', async () => {
    const store = memoryStore();
    const queue = new AttemptQueue(store, {
      userId: 'bart',
      attemptId: 'a1',
      tabId: 't1',
      quizId: 'quiz1',
      deadline: null,
      skewMs: 0,
    });
    const lots = Object.fromEntries(
      Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => [`q${i}`, { answer: single('a'), seq: 1 }]),
    );
    queue.write(lots);
    await queue.idle();
    expect(queue.healthy).toBe(true);
    expect(Object.keys(store.records.get('bart:a1:t1')!.entries)).toHaveLength(MAX_ENTRIES);
    vi.spyOn(store, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    queue.write({ q1: { answer: single('b'), seq: 2 } });
    await expect(queue.idle()).resolves.toBeUndefined();
    // Only the error's name is logged, never the answers (S9, CONTEXT: answers are never logged).
    expect(warn).toHaveBeenCalledWith('[quizzes] offline queue: write failed', { name: 'QuotaExceededError' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SINGLE_CHOICE');
    expect(queue.healthy).toBe(false); // the banner no longer says the browser keeps them (DEVCR NIT-2)
  });

  it('setTiming anchors the expiry on the server clock', async () => {
    const store = memoryStore();
    const queue = new AttemptQueue(
      store,
      { userId: 'bart', attemptId: 'a1', tabId: 't1', quizId: 'quiz1', deadline: null, skewMs: 0 },
      () => NOW,
    );
    queue.setTiming('2026-12-01T10:10:00Z', '2026-12-01T10:00:30Z');
    queue.write({ q1: { answer: single('a'), seq: 1 } });
    await queue.idle();
    expect(store.records.get('bart:a1:t1')).toMatchObject({ deadline: '2026-12-01T10:10:00Z', skewMs: 30_000 });
  });
});

describe('two tabs of one attempt (#234)', () => {
  const base = (tabId: string) => ({
    userId: 'bart',
    attemptId: 'a1',
    tabId,
    quizId: 'quiz1',
    deadline: null,
    skewMs: 0,
  });

  it('two tabs write their own records: neither overwrites the other', async () => {
    const store = memoryStore();
    const a = new AttemptQueue(store, base('tabA'));
    const b = new AttemptQueue(store, base('tabB'));
    a.write({ q1: { answer: single('a'), seq: 1 } });
    b.write({ q2: { answer: single('b'), seq: 1 } });
    await Promise.all([a.idle(), b.idle()]);
    expect([...store.records.keys()].sort()).toEqual(['bart:a1:tabA', 'bart:a1:tabB']);
    expect(store.records.get('bart:a1:tabA')?.entries).toEqual({ q1: { answer: single('a'), seq: 1 } });
    expect(store.records.get('bart:a1:tabB')?.entries).toEqual({ q2: { answer: single('b'), seq: 1 } });
  });

  it('mergeEntries: per question the highest seq wins, answers of other questions are all kept', () => {
    const merged = mergeEntries([
      record({
        tabId: 'a',
        entries: { q1: { answer: single('old'), seq: 2 }, q2: { answer: single('only-a'), seq: 1 } },
      }),
      record({
        tabId: 'b',
        entries: { q1: { answer: single('new'), seq: 5 }, q3: { answer: single('only-b'), seq: 1 } },
      }),
    ]);
    expect(merged).toEqual({
      q1: { answer: single('new'), seq: 5 },
      q2: { answer: single('only-a'), seq: 1 },
      q3: { answer: single('only-b'), seq: 1 },
    });
  });

  it("adopt: the answers are in this tab's record before the other records go, and its own record is never deleted", async () => {
    const store = memoryStore([record({ tabId: 'old', entries: { q2: { answer: single('b'), seq: 1 } } })]);
    const order: string[] = [];
    const put = store.put;
    const del = store.delete;
    store.put = async (r) => (order.push(`put ${r.key}`), put(r));
    store.delete = async (k) => (order.push(`delete ${k}`), del(k));
    const queue = new AttemptQueue(store, base('new'));
    queue.adopt({ q2: { answer: single('b'), seq: 1 } }, ['bart:a1:old', 'bart:a1:new']);
    await queue.idle();
    expect(order).toEqual(['put bart:a1:new', 'delete bart:a1:old']);
    expect(store.records.get('bart:a1:new')?.entries).toEqual({ q2: { answer: single('b'), seq: 1 } });
    expect([...store.records.keys()]).toEqual(['bart:a1:new']);
  });

  it('adopt: when this tab cannot write its record, the other records stay (nothing is lost)', async () => {
    const store = memoryStore([record({ tabId: 'old' })]);
    vi.spyOn(store, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const queue = new AttemptQueue(store, base('new'));
    queue.adopt({ q1: { answer: single('i1'), seq: 2 } }, ['bart:a1:old']);
    await queue.idle();
    expect(store.records.has('bart:a1:old')).toBe(true);
  });
});
