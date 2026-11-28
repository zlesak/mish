import type { Db } from 'mongodb';
import type { Logger } from '../logging/logger';
import type { JobContext } from '../queue/queue';

/**
 * AS-06 (skeleton): multi-step operations (GridFS files + a document) order their steps so a crash leaves at most
 * orphaned files, and a recurring cleanup job removes them. Modules register their cleanup tasks here; the kit runs all of
 * them in one recurring job `kit.cleanup` (CLEANUP_INTERVAL_S) on the worker's pool. The first real task comes with the
 * models module (M2: files without a model, MOD-008).
 */
export interface CleanupTask {
  /** Stable name for logs. */
  readonly name: string;
  /** Removes what nobody refers to any more; returns how many items it removed. Must be safe to run repeatedly. */
  run(context: { readonly db: Db; readonly signal: AbortSignal }): Promise<number>;
}

export const CLEANUP_JOB = 'kit.cleanup';

export class CleanupRegistry {
  private readonly tasks: CleanupTask[] = [];

  register(task: CleanupTask): void {
    if (this.tasks.some((t) => t.name === task.name)) throw new Error(`cleanup task ${task.name} registered twice`);
    this.tasks.push(task);
  }

  get names(): readonly string[] {
    return this.tasks.map((t) => t.name);
  }

  /**
   * The job handler: every task runs even when another fails; a failure fails the job afterwards, so it is retried
   * and in the end dead-lettered with an alert (a cleanup that never works must not go unnoticed).
   */
  handler(logger: Logger): (job: JobContext) => Promise<void> {
    return async (job) => {
      const failed: string[] = [];
      for (const task of this.tasks) {
        if (job.signal.aborted) break;
        try {
          const removed = await task.run({ db: job.db, signal: job.signal });
          logger.info(
            { 'event.dataset': 'mish.cleanup', 'mish.cleanup.task': task.name, 'mish.cleanup.removed': removed },
            'cleanup task done',
          );
        } catch (e) {
          failed.push(task.name);
          logger.error(
            { 'event.dataset': 'mish.cleanup', 'mish.cleanup.task': task.name, err: e },
            'cleanup task failed',
          );
        }
      }
      if (failed.length > 0) throw new Error(`cleanup tasks failed: ${failed.join(', ')}`);
    };
  }
}
