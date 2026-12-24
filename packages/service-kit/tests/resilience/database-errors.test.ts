import {
  MongoClient,
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
} from 'mongodb';
import { describe, expect, it } from 'vitest';
import { isDatabaseUnavailable } from '../../src/resilience/database-errors';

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
  ])('is true for %s', (_name, error) => {
    expect(isDatabaseUnavailable(error)).toBe(true);
  });

  it.each([
    ['a duplicate key', serverError(11000)],
    ['a refused document', serverError(121)],
    ['a write conflict', serverError(112)],
    ['a bug', new TypeError('x is undefined')],
    ['a thrown string', 'boom'],
    ['nothing', undefined],
  ])('is false for %s', (_name, error) => {
    expect(isDatabaseUnavailable(error)).toBe(false);
  });

  it('knows the error a real client throws with no server there', async () => {
    const client = new MongoClient('mongodb://127.0.0.1:1/x', { serverSelectionTimeoutMS: 100 });
    const error = await client
      .db()
      .collection('a')
      .findOne({})
      .catch((e: unknown) => e);
    await client.close();
    expect(isDatabaseUnavailable(error)).toBe(true);
  });
});
