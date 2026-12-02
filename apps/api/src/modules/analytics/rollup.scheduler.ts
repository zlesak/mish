import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import { JobQueue, KIT_CONFIG, KIT_LOGGER, QueueWorker, type AppConfig, type Logger } from '@mish/service-kit';
import { ROLLUP_JOB, runRollup } from './rollup';

/** The rollup's clock (tests move it). */
export const ANALYTICS_CLOCK = Symbol('mish.analytics.clock');
export type Clock = () => Date;

/** How often the rollup looks for a closed month without a summary: it computes a month once, right after it closes. */
export const ROLLUP_EVERY_MS = 24 * 3600 * 1000;

/** Registers the monthly rollup on the worker (separate pool, AS-02) and schedules it at start and daily (AN-006). */
@Injectable()
export class RollupScheduler implements OnModuleInit, OnApplicationBootstrap {
  constructor(
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(ANALYTICS_CLOCK) private readonly clock: Clock,
    private readonly queue: JobQueue,
    private readonly worker: QueueWorker,
  ) {}

  onModuleInit(): void {
    this.worker.register(
      ROLLUP_JOB,
      async (job) => {
        const months = await runRollup(job.db, this.clock(), job.signal);
        this.logger.info(
          { 'event.dataset': 'mish.analytics', 'event.action': 'analytics-rollup', 'mish.analytics.months': months },
          months.length === 0 ? 'analytics rollup: nothing to do' : `analytics rollup: ${months.length} month(s)`,
        );
      },
      { concurrency: 1, maxAttempts: 3, timeoutMs: 15 * 60_000, backoffBaseMs: 60_000 },
    );
  }

  onApplicationBootstrap(): void {
    if (this.config.WORKERS_ENABLED) this.worker.every(this.queue, ROLLUP_JOB, ROLLUP_EVERY_MS);
  }
}
