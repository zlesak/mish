import type { ClientSession, MongoClient } from 'mongodb';
import type { AppError } from '../result/problem';
import { err, ok, type Result } from '../result/result';

/**
 * Thrown inside `withTransaction` to abort it with an expected refusal: nothing is written and the work is not run
 * again. `transact` answers its `appError`.
 */
export class TransactionAbort extends Error {
  constructor(readonly appError: AppError) {
    super(appError.code);
    this.name = 'TransactionAbort';
  }
}

/**
 * Runs `work` in one transaction on a new session of `client`, ends the session and answers what `work` returned.
 * A worker passes its own client (`job.client`), a request the application's.
 *
 * The driver runs `work` again after a transient error (a write conflict is one), so everything in it must be safe to
 * repeat: pass the session to every write, and reset whatever `work` sets outside itself. An unknown result of the
 * commit repeats only the commit. Any other error aborts the transaction and is thrown unchanged. A call inside `work`
 * would be a second, independent transaction: pass the session on instead.
 */
export async function withTransaction<T>(
  client: MongoClient,
  work: (session: ClientSession) => Promise<T>,
): Promise<T> {
  const session = client.startSession();
  try {
    return await session.withTransaction(() => work(session));
  } finally {
    await session.endSession();
  }
}

/**
 * `withTransaction` of work that may refuse: a `TransactionAbort` is answered as its error, what the work returned as the
 * value. Any other error, a lost connection included, is thrown unchanged.
 */
export async function transact<T>(
  client: MongoClient,
  work: (session: ClientSession) => Promise<T>,
): Promise<Result<T, AppError>> {
  try {
    return ok(await withTransaction(client, work));
  } catch (e) {
    if (e instanceof TransactionAbort) return err(e.appError);
    throw e;
  }
}
