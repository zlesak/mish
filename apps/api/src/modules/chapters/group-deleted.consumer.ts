import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession } from 'mongodb';
import { OutboxRelay, readEvent, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { EVENTS } from '../../shared/events';
import { ChaptersService } from './chapters.service';

export const GROUP_DELETED_CONSUMER = 'chapters.group-deleted';

/**
 * GroupDeleted → remove the group's chapter access grants and leave its tombstone (CRS-020, docs/events.md, ADR 0007
 * "Smazání skupiny přes GroupDeleted"). Idempotent by eventId (the relay's dedup record commits with these writes,
 * AS-04) and by itself (the removal and the `$max` tombstone repeat harmlessly). Access ended before this runs: a
 * deleted group has no members (CoursesPublicApi.groupIdsOf), so this only tidies the grant list.
 */
@Injectable()
export class GroupDeletedConsumer implements OnModuleInit, EventConsumer {
  readonly name = GROUP_DELETED_CONSUMER;
  readonly types = ['GroupDeleted'] as const;

  constructor(
    private readonly relay: OutboxRelay,
    private readonly chapters: ChaptersService,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const { data } = readEvent(EVENTS, this.types, event);
    await this.chapters.removeGroupGrants(data.groupId, data.version, session);
  }
}
