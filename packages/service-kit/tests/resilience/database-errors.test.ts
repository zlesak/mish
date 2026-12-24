import {
  MongoBulkWriteError,
  MongoClient,
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
  type Collection,
} from 'mongodb';
import { describe, expect, it } from 'vitest';
import { isCommitUnknown, isDatabaseUnavailable } from '../../src/resilience/database-errors';

const serverError = (code: number) => new MongoServerError({ message: 'server', code });

describe('isDatabaseUnavailable', () => {
  it.each([
    ['no server in time', new MongoServerSelectionError('timed out', {} as never)],
    ['a lost connection', new MongoNetworkError('connection reset')],
    ['a socket timeout', new MongoNetworkTimeoutError('timed out')],
    ['a closed client', new MongoTopologyClosedError()],
    ['no free connection', Object.assign(new Error('pool'), { name: 'MongoWaitQueueTimeoutError' })],
    ['an operation past its time limit', serverError(50)],
    ['a primary stepping down', serverError(189)],
    ['a server shutting down', serverError(91)],
    ['not the primary', serverError(10107)],
    // The driver wraps what ends a bulk write once it has begun.
    [
      'a bulk write that lost the connection',
      new MongoBulkWriteError(new MongoNetworkError('x') as never, {} as never),
    ],
    [
      'a bulk write that found no server',
      new MongoBulkWriteError(new MongoServerSelectionError('x', {} as never) as never, {} as never),
    ],
  ])('is true for %s', (_name, error) => {
    expect(isDatabaseUnavailable(error)).toBe(true);
  });

  it.each([
    ['a duplicate key', serverError(11000)],
    ['a refused document', serverError(121)],
    ['a write conflict', serverError(112)],
    ['a duplicate key in a bulk write', new MongoBulkWriteError({ message: 'dup', code: 11000 }, {} as never)],
    ['a bulk write ended by a bug', new MongoBulkWriteError(new TypeError('x') as never, {} as never)],
    ['a bug', new TypeError('x is undefined')],
    ['a thrown string', 'boom'],
    ['nothing', undefined],
  ])('is false for %s', (_name, error) => {
    expect(isDatabaseUnavailable(error)).toBe(false);
  });

  it.each([
    ['findOne', (c: Collection) => c.findOne({})],
    ['insertMany', (c: Collection) => c.insertMany([{}])],
    ['bulkWrite', (c: Collection) => c.bulkWrite([{ insertOne: { document: {} } }])],
  ])('knows the error %s of a real client throws with no server there', async (_name, run) => {
    const client = new MongoClient('mongodb://127.0.0.1:1/x', { serverSelectionTimeoutMS: 100 });
    const error = await run(client.db().collection('a')).catch((e: unknown) => e);
    await client.close();
    expect(isDatabaseUnavailable(error)).toBe(true);
  });
});

describe('isCommitUnknown (#737)', () => {
  it('a commit whose result the driver could not learn, whatever its code', () => {
    const error = new MongoServerError({ message: 'waiting for replication timed out', code: 64 });
    expect(isCommitUnknown(error)).toBe(false);
    error.addErrorLabel('UnknownTransactionCommitResult');
    expect(isCommitUnknown(error)).toBe(true);
  });

  it('a lost database is one too; a refused write is not', () => {
    expect(isCommitUnknown(new MongoNetworkError('lost'))).toBe(true);
    expect(isCommitUnknown(serverError(11000))).toBe(false);
  });
});
