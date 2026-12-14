import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient } from 'mongodb';
import { KIT_MONGO, OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { ModelsPublicApi } from '../models';
import { parseModelEvent } from '../../shared/model-event';
import { recomputeModelChapters } from './chapter-issues';

export const CHAPTER_ISSUES_CONSUMER = 'chapters.chapter-issues';

/**
 * ModelChanged / ModelDeleted → the stored `issueCount` of the chapters over the model (CH-039, docs/events.md "Modely",
 * PV-8): after a replacement an area may be gone (R88), after a delete the whole model. What changed is read from
 * `models` now (`ModelsPublicApi.getAreas`), never from the event. Publication does not break a link (a student sees
 * "Model teď není dostupný", #50), so ModelPublished / ModelUnpublished are not heard. Idempotent by eventId (the relay's
 * dedup record commits with these writes, AS-04) and ordered by the model's `version` (chapter-issues.ts). A malformed
 * event can never succeed, so it is dropped rather than retried.
 */
@Injectable()
export class ChapterIssuesConsumer implements OnModuleInit, EventConsumer {
  readonly name = CHAPTER_ISSUES_CONSUMER;
  readonly types = ['ModelChanged', 'ModelDeleted'] as const;

  constructor(
    private readonly relay: OutboxRelay,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly models: ModelsPublicApi,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const parsed = parseModelEvent(event.data);
    if (parsed === null) return;
    await recomputeModelChapters(this.mongo.db(), this.models, parsed.modelId, parsed.version, session);
  }
}
