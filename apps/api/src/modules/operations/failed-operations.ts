import type { Collection, Db } from 'mongodb';
import { JOBS_COLLECTION, type JobDocument } from '@mish/service-kit';
import type { OperationDocument } from './operation';

/** The recurring job that ends operations whose job will not run again (#522). */
export const FAILED_OPERATIONS_JOB = 'operations.failed-cleanup';
export const FAILED_OPERATIONS_EVERY_MS = 60_000;
/** Unfinished operations one run looks at; the next run goes on with those looked at longest ago. */
export const FAILED_OPERATIONS_BATCH = 100;

/** An unfinished operation whose job is dead (`job`) or gone (`job` undefined). */
export interface AbandonedOperation {
  readonly operation: OperationDocument;
  readonly job: JobDocument | undefined;
}

/**
 * The query of one run: the unfinished operations looked at longest ago (a new one counts from its start). Served by the index
 * `{ state, checkedAt }` without sorting in memory.
 */
export const unfinishedOperations = (operations: Collection<OperationDocument>) =>
  operations
    .find({ state: { $in: ['queued', 'running'] } })
    .sort({ checkedAt: 1 })
    .limit(FAILED_OPERATIONS_BATCH);

/**
 * One run's work. The batch is stamped `checkedAt`, so live operations (a long queue) never keep a dead one behind them
 * out of reach. An operation and its job commit together and share the id, so a missing job is really gone.
 */
export async function findAbandoned(db: Db, operations: Collection<OperationDocument>): Promise<AbandonedOperation[]> {
  const batch = await unfinishedOperations(operations).toArray();
  if (batch.length === 0) return [];
  const ids = batch.map((o) => o._id);
  await operations.updateMany({ _id: { $in: ids } }, { $set: { checkedAt: new Date() } });
  const jobs = new Map(
    (
      await db
        .collection<JobDocument>(JOBS_COLLECTION)
        .find({ _id: { $in: ids } })
        .toArray()
    ).map((j) => [j._id, j]),
  );
  return batch.flatMap((operation) => {
    const job = jobs.get(operation._id);
    return job === undefined || job.state === 'dead' ? [{ operation, job }] : [];
  });
}
