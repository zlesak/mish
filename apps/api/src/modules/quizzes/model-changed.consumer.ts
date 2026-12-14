import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession } from 'mongodb';
import { OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { parseModelEvent } from '../../shared/model-event';
import { QuizIssueProjection } from './issue-projection';

export const QUIZ_MODEL_CHANGED_CONSUMER = 'quizzes.model-changed';

/**
 * Model events → the stored `issueCount` of the quizzes over the model (QZ-049, docs/events.md "Modely", PV-8).
 * ModelChanged (areas after a replacement, metadata) and ModelDeleted as the plan names them, and also ModelPublished /
 * ModelUnpublished: a quiz over an unpublished model has the finding MODEL_NOT_PUBLISHED in its detail (R43, QZ-043),
 * and the stored count must be the detail's. Idempotent by eventId (the relay's dedup record commits with these writes,
 * AS-04) and ordered by the model's `version` (QuizIssueProjection). A malformed event can never succeed, so it is
 * dropped rather than retried.
 */
@Injectable()
export class QuizModelChangedConsumer implements OnModuleInit, EventConsumer {
  readonly name = QUIZ_MODEL_CHANGED_CONSUMER;
  readonly types = ['ModelChanged', 'ModelPublished', 'ModelUnpublished', 'ModelDeleted'] as const;

  constructor(
    private readonly relay: OutboxRelay,
    private readonly projection: QuizIssueProjection,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const parsed = parseModelEvent(event.data);
    if (parsed === null) return;
    await this.projection.recompute(parsed.modelId, parsed.version, session);
  }
}
