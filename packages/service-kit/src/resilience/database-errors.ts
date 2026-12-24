import { MongoBulkWriteError, MongoNetworkError, MongoServerError, MongoServerSelectionError } from 'mongodb';

/** Errors of the driver that are not exported as classes, or say only that the client has no connection to use. */
const NAMES: ReadonlySet<string> = new Set([
  'MongoNotConnectedError',
  'MongoTopologyClosedError',
  'MongoServerClosedError',
  'MongoPoolClosedError',
  'MongoWaitQueueTimeoutError',
  'MongoOperationTimeoutError',
]);

/**
 * Server answers that say "not now": the driver's retryable codes (unreachable host, a server shutting down or no
 * longer primary) and MaxTimeMSExpired (50).
 */
const CODES: ReadonlySet<unknown> = new Set([6, 7, 50, 89, 91, 189, 262, 9001, 10107, 11600, 11602, 13435, 13436]);

/**
 * The database could not be reached or did not answer in time (#723), so the same request can work later. A duplicate
 * key, a refused document or a bug is not one. It does not say that a write did not happen: the answer may have been
 * lost after the server had done it.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (error instanceof MongoNetworkError || error instanceof MongoServerSelectionError) return true;
  // insertMany and bulkWrite wrap whatever ended them, a lost connection too; the original is in `errorResponse`.
  if (error instanceof MongoBulkWriteError && isDatabaseUnavailable(error.errorResponse)) return true;
  if (error instanceof MongoServerError) return CODES.has(error.code);
  return error instanceof Error && NAMES.has(error.name);
}

/**
 * A failed write after which it is not known whether it was stored (#737): the database was lost, or the driver could
 * not learn the result of a commit. Nothing that the write may refer to is deleted then.
 */
export function isCommitUnknown(error: unknown): boolean {
  if (isDatabaseUnavailable(error)) return true;
  return (
    (error as { hasErrorLabel?: (label: string) => boolean } | null)?.hasErrorLabel?.(
      'UnknownTransactionCommitResult',
    ) === true
  );
}

/** `Retry-After` of the 503 answered for such an error, seconds. */
export const DATABASE_RETRY_AFTER_S = 5;
