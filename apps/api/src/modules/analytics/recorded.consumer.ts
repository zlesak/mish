import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, Db, MongoClient } from 'mongodb';
import {
  holdOutboxEntry,
  KIT_MONGO,
  LEARNING_EVENT_TYPE,
  LEARNING_EVENT_VERSION,
  learningStatementSchema,
  OutboxRelay,
  type EventConsumer,
  type EventEnvelope,
} from '@mish/service-kit';
import { storeStatement } from './statements';

export const RECORDED_CONSUMER = 'analytics';

/** The error of a record outside the schema. Deliberately without the record or the schema's details (no content in logs). */
export class InvalidLearningEventError extends Error {
  constructor(version: number) {
    super(`${LEARNING_EVENT_TYPE} v${version}: data outside the schema`);
    this.name = 'InvalidLearningEventError';
  }
}

/**
 * Writes `LearningEventRecorded` v1 into `analytics_statements` (ADR 0008 R72). Idempotent by eventId twice over: the
 * relay's dedup record commits with the write (AS-04), and the statement's `_id` is the eventId, written with
 * `$setOnInsert`, so even a replay past the dedup window changes nothing (AN-005). Order does not matter: statements are
 * independent. A record outside the closed schema fails the delivery and ends dead-lettered (the relay logs only type,
 * eventId and this error's message, never the data). Before writing it holds its own outbox entry: if the learner's
 * erasure purged it first, nothing is written (AN-004).
 */
@Injectable()
export class LearningRecordedConsumer implements OnModuleInit, EventConsumer {
  readonly name = RECORDED_CONSUMER;
  readonly types = [LEARNING_EVENT_TYPE] as const;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly relay: OutboxRelay,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  private get db(): Db {
    return this.mongo.db();
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    if (event.version !== LEARNING_EVENT_VERSION) throw new InvalidLearningEventError(event.version);
    const parsed = learningStatementSchema.safeParse(event.data);
    if (!parsed.success) throw new InvalidLearningEventError(event.version);
    if (!(await holdOutboxEntry(this.db, event.eventId, session))) return;
    await storeStatement(this.db, event.eventId, parsed.data, session);
  }
}
