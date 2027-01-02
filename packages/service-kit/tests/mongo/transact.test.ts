import { MongoNetworkError, MongoServerError, type ClientSession, type Collection } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { transact, TransactionAbort } from '../../src/mongo/transaction';
import { versionProblem } from '../../src/mongo/version';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';

interface Doc {
  _id: string;
  value: number;
}

let t: TestDatabase;
let docs: Collection<Doc>;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
});
afterAll(() => t.close());

beforeEach(async () => {
  docs = t.db.collection<Doc>('transact');
  await docs.deleteMany({});
  await docs.insertOne({ _id: 'counter', value: 0 });
});
afterEach(() => vi.restoreAllMocks());

const value = async () => (await docs.findOne({ _id: 'counter' }))?.value;
const increment = (session: ClientSession) => docs.updateOne({ _id: 'counter' }, { $inc: { value: 1 } }, { session });
const transient = () => new MongoServerError({ message: 'not now', errorLabels: ['TransientTransactionError'] });
const refusal = { code: 'VERSION_CONFLICT', params: { currentVersion: 3 } } as const;

describe('transact', () => {
  it('commits and answers what the work returned as a value', async () => {
    const answer = await transact(t.client, async (session) => {
      await increment(session);
      return 'done';
    });

    expect(answer).toEqual({ ok: true, value: 'done' });
    expect(await value()).toBe(1);
  });

  it('answers a refusal as its error, with nothing written and no second run', async () => {
    let runs = 0;
    const answer = await transact(t.client, async (session) => {
      runs++;
      await increment(session);
      throw new TransactionAbort(refusal);
    });

    expect(answer).toEqual({ ok: false, error: refusal });
    expect(runs).toBe(1);
    expect(await value()).toBe(0);
  });

  it('passes another error through unchanged and writes nothing', async () => {
    const error = new Error('boom');
    const answer = transact(t.client, async (session) => {
      await increment(session);
      throw error;
    });

    await expect(answer).rejects.toBe(error);
    expect(await value()).toBe(0);
  });

  it('answers the run the driver repeated, a value', async () => {
    let runs = 0;
    const answer = await transact(t.client, async (session) => {
      await increment(session);
      if (++runs === 1) throw transient();
      return runs;
    });

    expect(answer).toEqual({ ok: true, value: 2 });
    expect(await value()).toBe(1);
  });

  it('answers a refusal of the run the driver repeated', async () => {
    let runs = 0;
    const answer = await transact(t.client, async (session) => {
      await increment(session);
      if (++runs === 1) throw transient();
      throw new TransactionAbort(refusal);
    });

    expect(answer).toEqual({ ok: false, error: refusal });
    expect(runs).toBe(2);
    expect(await value()).toBe(0);
  });

  it('throws a lost connection as it came, never as a refusal', async () => {
    const lost = new MongoNetworkError('connection lost');
    const answer = transact(t.client, async () => {
      throw lost;
    });

    await expect(answer).rejects.toBe(lost);
  });
});

describe('versionProblem', () => {
  it('is NOT_FOUND for a document that is gone', () => {
    expect(versionProblem(null)).toEqual({ code: 'NOT_FOUND' });
  });

  it('is VERSION_CONFLICT with the stored version otherwise', () => {
    expect(versionProblem({ version: 3 })).toStrictEqual(refusal);
  });
});
