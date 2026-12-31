import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient } from 'mongodb';
import { KIT_MONGO, OutboxRelay, readEvent, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { EVENTS } from '../../shared/events';
import { QUIZ_OWNERS_COLLECTION, type QuizOwnerDocument } from './attempt';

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
    const { type, data } = readEvent(EVENTS, this.types, event);
    const owners = this.mongo.db().collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION);
    const { ownerId } = data;
    // Read then write in the relay's transaction (a duplicate-key error would abort it): a concurrent delivery of
    // another event of the same quiz conflicts on this document and is retried.
    const prev = await owners.findOne({ _id: data.quizId }, { session });
    if (prev !== null && prev.version >= data.version) return; // older, repeated, or after the tombstone
    await owners.updateOne(
      { _id: data.quizId },
      { $set: { ownerId, version: data.version, deleted: type === 'QuizDeleted' } },
      { upsert: true, session },
    );
  }
}
