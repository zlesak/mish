import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
  type Provider,
} from '@nestjs/common';
import { MongoClient } from 'mongodb';
import { mongoServerSelectionTimeoutMs, type AppConfig } from '../config/config';
import { DomainEventPublisher } from '../events/events';
import { ensureIdempotencyIndexes } from '../idempotency/idempotency';
import type { Logger } from '../logging/logger';
import { OutboxRelay } from '../outbox/relay';
import { JobQueue, QueueWorker } from '../queue/queue';
import { KIT_CONFIG, KIT_LOGGER, KIT_MONGO } from '../nest/tokens';
import { CLEANUP_JOB, CleanupRegistry } from './cleanup';

/** The worker's own Mongo client: a separate connection pool from request handling (bulkhead, AS-02). */
export const KIT_WORKER_MONGO = Symbol('mish.kit.workerMongo');

/** Retry interval of index creation while Mongo is not reachable at startup. */
const INDEX_RETRY_MS = 10_000;

/**
 * Starts and stops the background work of the process: the outbox relay, the job worker and the recurring cleanup. They
 * start after every module registered its consumers and job kinds (onModuleInit), and stop first on shutdown: the
 * worker gives running jobs a grace period, then hands them back to the queue. Nothing here waits for Mongo, and
 * indexes are created as soon as it answers. The app as a whole does not start without it: main.ts runs the migrations
 * first, the process exits when they fail and is started again until Mongo is there.
 */
@Injectable()
export class AsyncLifecycle implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private indexTimer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_WORKER_MONGO) private readonly workerMongo: MongoClient,
    private readonly relay: OutboxRelay,
    private readonly queue: JobQueue,
    private readonly worker: QueueWorker,
    private readonly cleanup: CleanupRegistry,
  ) {}

  onApplicationBootstrap(): void {
    this.worker.register(CLEANUP_JOB, this.cleanup.handler(this.logger), { maxAttempts: 3, backoffBaseMs: 60_000 });
    this.ensureIndexes();
    if (!this.config.WORKERS_ENABLED) return;
    this.relay.start();
    this.worker.start(this.queue);
    this.worker.every(this.queue, CLEANUP_JOB, this.config.CLEANUP_INTERVAL_S * 1000);
  }

  // Before the request pool (KIT_MONGO) closes in onApplicationShutdown: running jobs may still need it.
  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.indexTimer);
    await this.relay.stop();
    await this.worker.stop(this.config.QUEUE_SHUTDOWN_GRACE_MS);
    await this.workerMongo.close();
  }

  private ensureIndexes(): void {
    this.createIndexes().catch((e: unknown) => {
      if (this.stopped) return;
      this.logger.warn({ 'event.dataset': 'mish.queue', err: e }, 'kit indexes not created yet; retrying');
      this.indexTimer = setTimeout(() => this.ensureIndexes(), INDEX_RETRY_MS);
      this.indexTimer.unref();
    });
  }

  private async createIndexes(): Promise<void> {
    await this.relay.ensureIndexes();
    await this.queue.ensureIndexes();
    await ensureIdempotencyIndexes(this.mongo.db());
  }
}

export function asyncKitProviders(config: AppConfig): Provider[] {
  return [
    {
      provide: KIT_WORKER_MONGO,
      useFactory: () =>
        new MongoClient(config.MONGO_URL, {
          maxPoolSize: config.QUEUE_POOL_SIZE,
          serverSelectionTimeoutMS: mongoServerSelectionTimeoutMs(config),
        }),
    },
    {
      provide: DomainEventPublisher,
      inject: [KIT_MONGO],
      useFactory: (mongo: MongoClient) => new DomainEventPublisher(mongo.db()),
    },
    { provide: JobQueue, inject: [KIT_MONGO], useFactory: (mongo: MongoClient) => new JobQueue(mongo.db()) },
    {
      provide: OutboxRelay,
      inject: [KIT_MONGO, KIT_LOGGER],
      useFactory: (mongo: MongoClient, logger: Logger) =>
        new OutboxRelay(mongo, mongo.db(), logger, {
          pollMs: config.OUTBOX_POLL_MS,
          deadRetentionDays: config.OUTBOX_DEAD_RETENTION_DAYS,
        }),
    },
    {
      provide: QueueWorker,
      inject: [KIT_WORKER_MONGO, KIT_LOGGER],
      useFactory: (mongo: MongoClient, logger: Logger) =>
        new QueueWorker(mongo, mongo.db(), logger, {
          pollMs: config.QUEUE_POLL_MS,
          maxConcurrency: config.QUEUE_MAX_CONCURRENCY,
        }),
    },
    CleanupRegistry,
    AsyncLifecycle,
  ];
}

export const ASYNC_KIT_EXPORTS = [
  DomainEventPublisher,
  JobQueue,
  OutboxRelay,
  QueueWorker,
  CleanupRegistry,
  KIT_WORKER_MONGO,
] as const;
