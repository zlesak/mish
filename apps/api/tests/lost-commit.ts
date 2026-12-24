import { MongoNetworkError, type MongoClient } from 'mongodb';
import { vi } from 'vitest';

/**
 * The commit goes through and its answer is lost: the first transaction of `client` after which `committed` holds
 * throws a network error, as the driver does when the database goes away at that moment (#737). `lost()` says whether
 * it happened; `restore` belongs to `afterEach`.
 */
export function loseCommitAnswer(client: MongoClient, committed: () => Promise<boolean>) {
  let lost = false;
  const start = client.startSession.bind(client);
  const spy = vi.spyOn(client, 'startSession').mockImplementation((options) => {
    const session = start(options);
    const run = session.withTransaction.bind(session);
    session.withTransaction = (async (...args: Parameters<typeof run>) => {
      const result = await run(...args);
      if (!lost && (await committed())) {
        lost = true;
        throw new MongoNetworkError('the answer of the commit was lost');
      }
      return result;
    }) as typeof session.withTransaction;
    return session;
  });
  return { lost: () => lost, restore: () => spy.mockRestore() };
}
