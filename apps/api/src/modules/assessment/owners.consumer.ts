import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient } from 'mongodb';
import { KIT_MONGO, OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { QUIZ_OWNERS_COLLECTION, type QuizOwnerDocument } from './attempt';

/** docs/events.md as `quizzes` publishes them (version 1). Only the fields this projection reads. */
interface QuizChanged {
  quizId: string;
  ownerId: string | null;
  version: number;
}
interface QuizDeleted {
  quizId: string;
  ownerId: string | null;
  version: number;
}

export const QUIZ_OWNERS_CONSUMER = 'assessment.quiz-owners';

/**
 * Projection quizId → ownerId for the matrix condition `quiz-owner` (ADR 0006 R49, docs/events.md AS-05). Idempotent by
 * eventId (the relay's dedup record commits with this write, AS-04) and independent of order: an entry keeps the last
 * applied `version`, an older or equal event is dropped. QuizDeleted (version = last + 1) leaves a tombstone with the
 * last owner, so a delayed QuizChanged cannot bring the quiz back and its results stay with the last owner. Unlike the
 * usage projection the tombstone never expires: results outlive the quiz (ASM-043).
 */
@Injectable()
export class QuizOwnersConsumer implements OnModuleInit, EventConsumer {
  readonly name = QUIZ_OWNERS_CONSUMER;
  readonly types = ['QuizChanged', 'QuizDeleted'] as const;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly relay: OutboxRelay,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const data = event.data as QuizChanged | QuizDeleted;
    if (typeof data?.quizId !== 'string' || typeof data.version !== 'number') {
      throw new Error(`${event.type} without quizId/version`);
    }
    const owners = this.mongo.db().collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION);
    const ownerId = typeof data.ownerId === 'string' ? data.ownerId : null;
    // Read then write in the relay's transaction (a duplicate-key error would abort it): a concurrent delivery of
    // another event of the same quiz conflicts on this document and is retried.
    const prev = await owners.findOne({ _id: data.quizId }, { session });
    if (prev !== null && prev.version >= data.version) return; // older, repeated, or after the tombstone
    await owners.updateOne(
      { _id: data.quizId },
      { $set: { ownerId, version: data.version, deleted: event.type === 'QuizDeleted' } },
      { upsert: true, session },
    );
  }
}
