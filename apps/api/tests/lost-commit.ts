import { MongoNetworkError, type MongoClient } from 'mongodb';
import { expect, vi } from 'vitest';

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

/**
 * The commit of `send` is not answered: 503. The repeat (`send` uses one `Idempotency-Key`) is 409
 * REQUEST_ALREADY_DONE; returns the id it names (#737).
 */
export async function repeatAfterLostCommit(
  client: MongoClient,
  committed: () => Promise<boolean>,
  send: () => Promise<{ status: number; body: { code?: string; params?: { id?: string } } }>,
): Promise<string | undefined> {
  const commit = loseCommitAnswer(client, committed);
  try {
    expect((await send()).status).toBe(503);
    expect(commit.lost()).toBe(true);
    const again = await send();
    expect([again.status, again.body.code]).toEqual([409, 'REQUEST_ALREADY_DONE']);
    return again.body.params?.id;
  } finally {
    commit.restore();
  }
}
