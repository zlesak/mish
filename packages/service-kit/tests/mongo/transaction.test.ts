import { MongoClient, MongoNetworkError, MongoServerError, type ClientSession, type Collection } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { TransactionAbort, withTransaction } from '../../src/mongo/transaction';
import { ProblemException } from '../../src/result/problem';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';

interface Doc {
  _id: string;
  value: number;
}

let t: TestDatabase;
let docs: Collection<Doc>;
let sessions: ClientSession[];

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
});
afterAll(() => t.close());

beforeEach(async () => {
  docs = t.db.collection<Doc>('docs');
  await docs.deleteMany({});
  await docs.insertOne({ _id: 'counter', value: 0 });
  sessions = [];
  watch(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** Records every session asked of the client (not the driver's implicit ones); `change` may tamper with it first. */
function watch(change: (session: ClientSession) => void) {
  vi.restoreAllMocks();
  const start = MongoClient.prototype.startSession.bind(t.client);
  vi.spyOn(t.client, 'startSession').mockImplementation((options) => {
    const session = start(options);
    // The driver opens implicit sessions of its own for operations outside a transaction.
    if (session.explicit) {
      change(session);
      sessions.push(session);
    }
    return session;
  });
}

const stored = async () => (await docs.find().sort({ _id: 1 }).toArray()).map((d) => [d._id, d.value]);
const increment = (session: ClientSession) => docs.updateOne({ _id: 'counter' }, { $inc: { value: 1 } }, { session });
const ended = () => expect(sessions.map((s) => s.hasEnded)).toEqual([true]);

describe('withTransaction', () => {
  it('commits all writes together and answers what the work returned', async () => {
    const answer = await withTransaction(t.client, async (session) => {
      await increment(session);
      await docs.insertOne({ _id: 'other', value: 7 }, { session });
      // Not visible outside before the commit: the writes really are in a transaction.
      expect(await stored()).toEqual([['counter', 0]]);
      return 'done';
    });

    expect(answer).toBe('done');
    expect(await stored()).toEqual([
      ['counter', 1],
      ['other', 7],
    ]);
    ended();
  });

  it('runs the work again after a write conflict and stores each write once', async () => {
    let runs = 0;
    await withTransaction(t.client, async (session) => {
      runs++;
      await docs.findOne({ _id: 'counter' }, { session });
      // Another writer commits between this transaction's read and its write.
      if (runs === 1) await docs.updateOne({ _id: 'counter' }, { $inc: { value: 10 } });
      await increment(session);
    });

    expect(runs).toBe(2);
    expect(await stored()).toEqual([['counter', 11]]);
    ended();
  });

  it('runs the work again after a transient error, without the writes of the failed run', async () => {
    let runs = 0;
    const answer = await withTransaction(t.client, async (session) => {
      runs++;
      await increment(session);
      if (runs === 1) {
        throw new MongoServerError({ message: 'not now', errorLabels: ['TransientTransactionError'] });
      }
      return runs;
    });

    expect(answer).toBe(2);
    expect(await stored()).toEqual([['counter', 1]]);
    ended();
  });

  it('repeats only the commit when its result is unknown, so the work runs once', async () => {
    let commits = 0;
    watch((session) => {
      const commit = session.commitTransaction.bind(session);
      session.commitTransaction = async () => {
        await commit();
        if (++commits === 1) {
          const lost = new MongoNetworkError('the answer of the commit was lost');
          lost.addErrorLabel('UnknownTransactionCommitResult');
          throw lost;
        }
      };
    });
    let runs = 0;
    await withTransaction(t.client, async (session) => {
      runs++;
      await increment(session);
    });

    expect([runs, commits]).toEqual([1, 2]);
    expect(await stored()).toEqual([['counter', 1]]);
    ended();
  });

  it('aborts on TransactionAbort: nothing written, no retry, the refusal reaches the caller as it was', async () => {
    const abort = new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: 3 } });
    let runs = 0;
    const result = withTransaction(t.client, async (session) => {
      runs++;
      await increment(session);
      await docs.insertOne({ _id: 'other', value: 7 }, { session });
      throw abort;
    });

    await expect(result).rejects.toBe(abort);
    expect(abort.appError).toEqual({ code: 'VERSION_CONFLICT', params: { currentVersion: 3 } });
    expect(runs).toBe(1);
    expect(await stored()).toEqual([['counter', 0]]);
    ended();
  });

  it.each([
    ['a problem with its status', new ProblemException({ code: 'INTERNAL_ERROR', status: 503 })],
    ['any other error', new Error('boom')],
    ['a database error that is not transient', new MongoServerError({ message: 'duplicate', code: 11000 })],
  ])('passes %s through unchanged and writes nothing', async (_name, error) => {
    let runs = 0;
    const result = withTransaction(t.client, async (session) => {
      runs++;
      await increment(session);
      throw error;
    });

    await expect(result).rejects.toBe(error);
    expect(runs).toBe(1);
    expect(await stored()).toEqual([['counter', 0]]);
    ended();
  });

  it('ends the session when the commit fails for good', async () => {
    const failure = new MongoServerError({ message: 'the commit was refused' });
    watch((session) => {
      session.commitTransaction = () => Promise.reject(failure);
    });

    await expect(withTransaction(t.client, increment)).rejects.toBe(failure);
    expect(await stored()).toEqual([['counter', 0]]);
    ended();
  });
});
