import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { ClientSession } from 'mongodb';
import {
  DomainEventPublisher,
  OUTBOX_COLLECTION,
  OutsideTransactionError,
  type OutboxDocument,
} from '../../src/events/events';
import { requestContext } from '../../src/logging/context';
import { holdOutboxEntry, purgeOutbox } from '../../src/outbox/purge';
import { captureLogger } from '../../src/testing';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';
import { OutboxRelay } from '../../src/outbox/relay';
import { learnerKey, LEARNER_KEY_PATTERN } from '../../src/learning/learner-key';
import { LearningEventPublisher, type LearningRecordInput } from '../../src/learning/publisher';
import { learningStatementSchema, type LearningEventData } from '../../src/learning/statement';

// The learning-analytics boundary of the kit (ADR 0008 R72/R73, AN-2): the pseudonym, the closed statement schema, the
// publisher over the outbox (Testcontainers replica set: it needs a transaction) and the outbox purge of the erasure.

const KEY_A = 'mish-test-learner-key-0000000000000000';
const KEY_B = 'mish-test-learner-key-1111111111111111';

describe('learnerKey (R73)', () => {
  it('AN-001: HMAC-SHA-256(sub, key) truncated to 128 bits, base64url (fixed vectors, RFC 4231 case 2 included)', () => {
    // RFC 4231 test case 2: HMAC-SHA-256("Jefe", "what do ya want for nothing?") = 5bdcc146bf60754e6a042426089575c7…
    expect(learnerKey('what do ya want for nothing?', 'Jefe')).toBe(
      Buffer.from('5bdcc146bf60754e6a042426089575c7', 'hex').toString('base64url'),
    );
    expect(learnerKey('bart-sub', KEY_A)).toBe('VkLBM0EmYpUX3xiyR1IJmw');
    expect(learnerKey('erik-sub', KEY_A)).toBe('G6pfQNPs5xb45n4Nq-nyxw');
    expect(learnerKey('bart-sub', KEY_B)).toBe('dYUDk53ySk5-NCPa2WXhAg');
    expect(learnerKey('bart-sub', KEY_A)).toMatch(LEARNER_KEY_PATTERN);
    expect(Buffer.from(learnerKey('bart-sub', KEY_A), 'base64url')).toHaveLength(16);
  });

  it('is deterministic per key, differs between keys and subjects, and refuses empty input', () => {
    expect(learnerKey('bart-sub', KEY_A)).toBe(learnerKey('bart-sub', KEY_A));
    expect(learnerKey('bart-sub', KEY_A)).not.toBe(learnerKey('bart-sub', KEY_B));
    expect(learnerKey('bart-sub', KEY_A)).not.toBe(learnerKey('erik-sub', KEY_A));
    expect(learnerKey('bart-sub', KEY_A)).not.toContain('bart');
    expect(() => learnerKey('', KEY_A)).toThrow();
    expect(() => learnerKey('bart-sub', '')).toThrow();
  });
});

const K = learnerKey('bart-sub', KEY_A);
const completion: LearningEventData = {
  k: K,
  v: 'completed',
  o: { t: 'quiz', id: 'quiz-1' },
  r: {
    completion: 'submitted',
    score: 0.75,
    durationMs: 120_000,
    q: [
      { id: 'q1', o: 'correct', resp: ['i1'], key: ['i1'], lastMs: 30_000 },
      { id: 'q2', o: 'incorrect', resp: ['a=b', 'c=d'], key: ['a=d', 'c=b'] },
      { id: 'q3', o: 'incorrect', resp: ['#ff0000'], key: ['#00ff00'], off: true },
      { id: 'q4', o: 'unanswered' },
    ],
  },
  c: { quizId: 'quiz-1', chapterId: 'ch-1', attempt: 2, src: 'server', rel: '2026.12.03-abc1234' },
  ts: new Date('2026-12-03T10:00:00Z'),
};

describe('learningStatementSchema (closed formats)', () => {
  it('accepts the shapes of T1 and T2 (completion with questions, reading, model view, area select)', () => {
    expect(learningStatementSchema.parse(completion)).toEqual(completion);
    for (const s of [
      { k: K, v: 'experienced', o: { t: 'chapter', id: 'ch-1' }, c: { chapterId: 'ch-1', src: 'server', rel: 'dev' } },
      { k: K, v: 'completed', o: { t: 'subchapter', id: 's-1', p: 'ch-1' }, c: { src: 'server', rel: 'dev' } },
      {
        k: K,
        v: 'experienced',
        o: { t: 'model', id: 'm-1' },
        r: { durationMs: 1_800_000, rot: 12, zoom: 3, tex: 1 },
        c: { modelId: 'm-1', modelVersion: 2, src: 'client', rel: '1.4.0' },
      },
      {
        k: K,
        v: 'interacted',
        o: { t: 'model-area', id: 'a-1', p: 'm-1' },
        r: { uv: [0.5, 1 / 256] },
        c: { src: 'client', rel: 'dev' },
      },
    ])
      expect(learningStatementSchema.safeParse({ ...s, ts: new Date() }).success).toBe(true);
  });

  it.each([
    ['sub next to the key', { sub: 'bart-sub' }],
    ['attemptId', { attemptId: 'a-1' }],
    ['resultId', { resultId: 'r-1' }],
    ['a name', { name: 'Bart' }],
    ['an e-mail', { email: 'bart@example.cz' }],
    ['an IP', { ip: '203.0.113.7' }],
    ['a user agent', { userAgent: 'Mozilla' }],
  ])('AN-002: refuses %s anywhere in the record (unknown fields)', (_, extra) => {
    expect(learningStatementSchema.safeParse({ ...completion, ...extra }).success).toBe(false);
    expect(learningStatementSchema.safeParse({ ...completion, c: { ...completion.c, ...extra } }).success).toBe(false);
    expect(learningStatementSchema.safeParse({ ...completion, o: { ...completion.o, ...extra } }).success).toBe(false);
    expect(learningStatementSchema.safeParse({ ...completion, r: { ...completion.r, ...extra } }).success).toBe(false);
    const q = [{ id: 'q1', o: 'correct', ...extra }];
    expect(learningStatementSchema.safeParse({ ...completion, r: { q } }).success).toBe(false);
  });

  it.each([
    ['free text as an answer', { r: { q: [{ id: 'q1', o: 'incorrect', resp: ['lebka a čelist'] }] } }],
    ['a sentence as a key', { r: { q: [{ id: 'q1', o: 'incorrect', key: ['Os frontale'] }] } }],
    ['a key that is not the pseudonym (raw sub)', { k: 'bart-sub' }],
    ['an unknown verb', { v: 'liked' }],
    ['an object id with spaces', { o: { t: 'quiz', id: 'quiz 1' } }],
    ['a score above 1', { r: { score: 75 } }],
    ['a duration over a week', { r: { durationMs: 8 * 24 * 3600 * 1000 } }],
    ['an unrounded UV', { r: { uv: [0.123, 0.5] } }],
    ['too many questions', { r: { q: Array.from({ length: 201 }, (_, i) => ({ id: `q${i}`, o: 'correct' })) } }],
    ['a release with free text', { c: { src: 'server', rel: 'mish by Bart' } }],
    ['a string timestamp', { ts: '2026-12-03T10:00:00Z' }],
  ])('AN-002: refuses %s', (_, change) => {
    expect(learningStatementSchema.safeParse({ ...completion, ...change }).success).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ publisher (Mongo)

let t: TestDatabase;
const flag = { on: true };
let publisher: LearningEventPublisher;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await new OutboxRelay(t.client, t.db, captureLogger().logger).ensureIndexes();
  publisher = new LearningEventPublisher(new DomainEventPublisher(t.db), {
    key: KEY_A,
    release: '2026.12.03-abc1234',
    enabled: () => flag.on,
  });
});
afterAll(() => t.close());
beforeEach(async () => {
  flag.on = true;
  await t.db.collection(OUTBOX_COLLECTION).deleteMany({});
  await t.db.collection('progress').deleteMany({});
});

const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
const reading: LearningRecordInput = {
  v: 'completed',
  o: { t: 'subchapter', id: 's-1', p: 'ch-1' },
  c: { chapterId: 'ch-1' },
};

async function inTransaction<T>(work: (session: ClientSession) => Promise<T>, fail = false): Promise<T | undefined> {
  const session = t.client.startSession();
  let out: T | undefined;
  try {
    await session.withTransaction(async () => {
      await t.db.collection('progress').insertOne({ at: new Date() }, { session });
      out = await work(session);
      if (fail) throw new Error('the producer’s own rule failed after the record');
    });
  } catch (e) {
    if (!fail) throw e;
  } finally {
    await session.endSession();
  }
  return out;
}

describe('LearningEventPublisher (R72)', () => {
  it('AN-001: writes LearningEventRecorded v1 with the pseudonym only: no sub anywhere in the outbox entry', async () => {
    const envelope = await inTransaction((session) => publisher.record('bart-sub', reading, { session }));
    const docs = await outbox().find().toArray();
    expect(docs).toHaveLength(1);
    expect(docs[0]?._id).toBe(envelope?.eventId);
    expect(docs[0]?.envelope).toMatchObject({
      type: 'LearningEventRecorded',
      version: 1,
      aggregate: { type: 'learner', id: K },
      data: {
        k: K,
        v: 'completed',
        o: { t: 'subchapter', id: 's-1', p: 'ch-1' },
        c: { chapterId: 'ch-1', src: 'server', rel: '2026.12.03-abc1234' },
        ts: expect.any(Date),
      },
    });
    expect(JSON.stringify(docs[0])).not.toContain('bart-sub');
    expect(publisher.learnerKeyOf('bart-sub')).toBe(K);
  });

  it('AN-001: the correlationId is fresh, never the request trace id (logs pair trace.id with user.id = sub)', async () => {
    const envelope = await requestContext.run({ traceId: 'TRACE-KANAREK-1', userId: 'bart-sub' }, () =>
      inTransaction((session) => publisher.record('bart-sub', reading, { session })),
    );
    const doc = await outbox().findOne({});
    expect(doc?.envelope.correlationId).toBe(envelope?.correlationId);
    expect(doc?.envelope.correlationId).not.toBe('TRACE-KANAREK-1');
    expect(doc?.envelope.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(doc)).not.toContain('TRACE-KANAREK-1');
  });

  it('AN-007: with collection off it writes nothing and returns null', async () => {
    flag.on = false;
    expect(await inTransaction((session) => publisher.record('bart-sub', reading, { session }))).toBeNull();
    expect(await outbox().countDocuments()).toBe(0);
    expect(await publisher.isEnabled()).toBe(false);
  });

  it('commits with the producer’s change or not at all (AS-03), and refuses to run outside a transaction', async () => {
    await inTransaction((session) => publisher.record('bart-sub', reading, { session }), true);
    expect(await outbox().countDocuments()).toBe(0);
    expect(await t.db.collection('progress').countDocuments()).toBe(0);
    const session = t.client.startSession();
    try {
      await expect(publisher.record('bart-sub', reading, { session })).rejects.toBeInstanceOf(OutsideTransactionError);
    } finally {
      await session.endSession();
    }
  });

  it('AN-002: a producer’s record outside the closed formats throws before anything reaches the outbox', async () => {
    const bad = { ...reading, r: { q: [{ id: 'q1', o: 'incorrect' as const, resp: ['volný text studenta'] }] } };
    await expect(inTransaction((session) => publisher.record('bart-sub', bad, { session }))).rejects.toThrow();
    const sneaky = { ...reading, c: { chapterId: 'ch-1', userId: 'bart-sub' } } as unknown as LearningRecordInput;
    await expect(inTransaction((session) => publisher.record('bart-sub', sneaky, { session }))).rejects.toThrow();
    expect(await outbox().countDocuments()).toBe(0);
  });

  it('the time is the server’s unless the producer states it; src and rel cannot be set by the producer', async () => {
    const ts = new Date('2026-12-03T08:00:00Z');
    const forged = {
      ...reading,
      ts,
      c: { chapterId: 'ch-1', src: 'client', rel: 'x' },
    } as unknown as LearningRecordInput;
    await inTransaction((session) => publisher.record('bart-sub', forged, { session }));
    const doc = await outbox().findOne({});
    expect((doc?.envelope.data as LearningEventData).ts).toEqual(ts);
    expect((doc?.envelope.data as LearningEventData).c).toEqual({
      chapterId: 'ch-1',
      src: 'server',
      rel: '2026.12.03-abc1234',
    });
  });
});

describe('purgeOutbox and holdOutboxEntry (R72 erasure)', () => {
  async function seed(status: OutboxDocument['status'], sub: string, type = 'LearningEventRecorded'): Promise<string> {
    const envelope = await inTransaction((session) => publisher.record(sub, reading, { session }));
    const id = envelope!.eventId;
    await outbox().updateOne({ _id: id }, { $set: { status, 'envelope.type': type } });
    return id;
  }

  it('AN-004: removes the learner’s entries in every state (pending, published, dead) and nothing else', async () => {
    for (const status of ['pending', 'published', 'dead'] as const) await seed(status, 'bart-sub');
    const other = await seed('pending', 'erik-sub');
    const otherType = await seed('pending', 'bart-sub', 'ModelProcessed');
    expect(await purgeOutbox(t.db, { type: 'LearningEventRecorded', data: { k: K } })).toBe(3);
    expect((await outbox().find().toArray()).map((d) => d._id).sort()).toEqual([other, otherType].sort());
    expect(await purgeOutbox(t.db, { type: 'LearningEventRecorded', data: { k: K } })).toBe(0);
  });

  it('refuses a filter that could remove more than meant', async () => {
    await expect(purgeOutbox(t.db, { type: 'LearningEventRecorded', data: {} })).rejects.toThrow();
    await expect(purgeOutbox(t.db, { type: '', data: { k: K } })).rejects.toThrow();
    await expect(purgeOutbox(t.db, { type: 'LearningEventRecorded', data: { k: '' } })).rejects.toThrow();
    await expect(purgeOutbox(t.db, { type: 'LearningEventRecorded', data: { 'k.$ne': 'x' } })).rejects.toThrow();
  });

  it('holdOutboxEntry: true while the entry exists, false once it was purged', async () => {
    const id = await seed('pending', 'bart-sub');
    expect(await inTransaction((session) => holdOutboxEntry(t.db, id, session))).toBe(true);
    await purgeOutbox(t.db, { type: 'LearningEventRecorded', data: { k: K } });
    expect(await inTransaction((session) => holdOutboxEntry(t.db, id, session))).toBe(false);
  });
});
