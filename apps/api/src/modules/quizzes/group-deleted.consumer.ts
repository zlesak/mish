import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession } from 'mongodb';
import { OutboxRelay, readEvent, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { EVENTS } from '../../shared/events';
import { TimeExceptionsService } from './time-exceptions.service';

export const QUIZ_GROUP_DELETED_CONSUMER = 'quizzes.group-deleted';

/**
 * GroupDeleted → the group's exceptions leave every quiz (QZ-095, docs/events.md). Repeats harmlessly. A deleted group
 * has no members, so nothing depends on when this runs.
 */
@Injectable()
export class GroupDeletedConsumer implements OnModuleInit, EventConsumer {
  readonly name = QUIZ_GROUP_DELETED_CONSUMER;
  readonly types = ['GroupDeleted'] as const;

  constructor(
    private readonly relay: OutboxRelay,
    private readonly exceptions: TimeExceptionsService,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const { data } = readEvent(EVENTS, this.types, event);
    await this.exceptions.removeGroup(data.groupId, session);
  }
}
