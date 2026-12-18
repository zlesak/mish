import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient } from 'mongodb';
import { KIT_MONGO, OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import type { AccessTarget } from './chapter';
import { applyCourseEvent, type CourseEvent, type ProjectedCourseGrant } from './course-grants';

export const COURSE_GRANTS_CONSUMER = 'chapters.course-grants';

const COURSE_EVENTS = ['CourseAccessGranted', 'CourseAccessRevoked', 'CourseChaptersChanged', 'CourseDeleted'] as const;

/**
 * Course events → the course projection of `chapters` and the inherited grants of the course's chapters (CRS-005,
 * CRS-027, CRS-028, CRS-035, docs/events.md "Kurzy", course-grants.ts). Idempotent by eventId (the relay's dedup record commits with
 * these writes, AS-04) and by itself (projection by version and grant id, tombstone, recomputation from the projection).
 * A malformed event can never succeed: dropped rather than retried (as GroupDeleted).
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
    const parsed = parseCourseEvent(event.type, event.data, new Date(event.occurredAt));
    if (parsed === null) return;
    await applyCourseEvent(this.mongo.db(), parsed, session);
  }
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isSub = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const ids = (v: unknown, valid: (x: unknown) => x is string): string[] | null =>
  Array.isArray(v) && v.every(valid) ? (v as string[]) : null;
function date(v: unknown): Date | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
function target(v: unknown): AccessTarget | null {
  const t = (v ?? {}) as { type?: unknown; userId?: unknown; groupId?: unknown };
  if (t.type === 'all-authenticated') return { type: 'all-authenticated' };
  if (t.type === 'user' && isSub(t.userId)) return { type: 'user', userId: t.userId };
  if (t.type === 'group' && isId(t.groupId)) return { type: 'group', groupId: t.groupId };
  return null;
}

/** The event's data as docs/events.md describes it, or null when it does not have that shape. */
export function parseCourseEvent(type: string, raw: unknown, occurredAt: Date): CourseEvent | null {
  const d = (raw ?? {}) as Record<string, unknown>;
  if (!isId(d['courseId']) || !isVersion(d['version'])) return null;
  const courseId = d['courseId'];
  const version = d['version'];
  switch (type) {
    case 'CourseAccessGranted': {
      const chapterIds = ids(d['chapterIds'], isId);
      const ownerIds = ids(d['ownerIds'], isSub);
      const t = target(d['target']);
      const validFrom = date(d['validFrom']);
      const validTo = date(d['validTo']);
      if (!isId(d['grantId']) || chapterIds === null || ownerIds === null || t === null) return null;
      if (validFrom === undefined || validTo === undefined || typeof d['createdByAdmin'] !== 'boolean') return null;
      // creatorId is required (the producer always sends it, docs/events.md): no fallback that would put a course id
      // into a user field (DEVCR-PV-3 NIT).
      if (!isSub(d['creatorId'])) return null;
      const grant: ProjectedCourseGrant = {
        grantId: d['grantId'],
        target: t,
        validFrom,
        validTo,
        createdByAdmin: d['createdByAdmin'],
        creatorId: d['creatorId'],
        created: occurredAt,
      };
      return { type, courseId, version, grant, chapterIds, ownerIds };
    }
    case 'CourseAccessRevoked':
      return isId(d['grantId']) ? { type, courseId, version, grantId: d['grantId'] } : null;
    case 'CourseChaptersChanged': {
      const chapterIds = ids(d['chapterIds'], isId);
      const ownerIds = ids(d['ownerIds'], isSub);
      return chapterIds === null || ownerIds === null ? null : { type, courseId, version, chapterIds, ownerIds };
    }
    case 'CourseDeleted':
      return { type, courseId, version };
    default:
      return null;
  }
}
