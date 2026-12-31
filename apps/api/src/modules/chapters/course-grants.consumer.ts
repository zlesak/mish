import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient } from 'mongodb';
import {
  KIT_MONGO,
  OutboxRelay,
  readEvent,
  type EventConsumer,
  type EventEnvelope,
  type ReadEvent,
} from '@mish/service-kit';
import { EVENTS } from '../../shared/events';
import { applyCourseEvent, type CourseEvent, type ProjectedCourseGrant } from './course-grants';

export const COURSE_GRANTS_CONSUMER = 'chapters.course-grants';

const COURSE_EVENTS = ['CourseAccessGranted', 'CourseAccessRevoked', 'CourseChaptersChanged', 'CourseDeleted'] as const;

/**
 * Course events → the course projection of `chapters` and the inherited grants of the course's chapters (CRS-005,
 * CRS-027, CRS-028, CRS-035, docs/events.md "Kurzy", course-grants.ts). Idempotent by eventId (the relay's dedup record commits with
 * these writes, AS-04) and by itself (projection by version and grant id, tombstone, recomputation from the projection).
 * A malformed event is refused (MalformedEventError, dead-lettered at once).
 */
@Injectable()
export class CourseGrantsConsumer implements OnModuleInit, EventConsumer {
  readonly name = COURSE_GRANTS_CONSUMER;
  readonly types = COURSE_EVENTS;

  constructor(
    private readonly relay: OutboxRelay,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const read = readEvent(EVENTS, this.types, event);
    await applyCourseEvent(this.mongo.db(), toCourseEvent(read, new Date(event.occurredAt)), session);
  }
}

/** The registry's data as the projection takes them. */
function toCourseEvent(read: ReadEvent<typeof EVENTS, (typeof COURSE_EVENTS)[number]>, created: Date): CourseEvent {
  if (read.type !== 'CourseAccessGranted') return { ...read.data, type: read.type } as CourseEvent;
  const { courseId, version, chapterIds, ownerIds, grantId, target, createdByAdmin, creatorId } = read.data;
  const date = (v: string | null) => (v === null ? null : new Date(v));
  const validFrom = date(read.data.validFrom);
  const validTo = date(read.data.validTo);
  const grant: ProjectedCourseGrant = { grantId, target, validFrom, validTo, createdByAdmin, creatorId, created };
  return { type: read.type, courseId, version, grant, chapterIds, ownerIds };
}
