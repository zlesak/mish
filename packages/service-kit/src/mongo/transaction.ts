import type { ClientSession, MongoClient } from 'mongodb';
import type { AppError } from '../result/problem';

/**
 * Thrown inside `withTransaction` to abort it with an expected refusal: nothing is written and the work is not run
 * again. The caller catches it around the transaction and answers `appError`.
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
