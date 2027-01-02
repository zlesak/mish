import { Inject, Injectable } from '@nestjs/common';
import type { Document, Filter, MongoClient } from 'mongodb';
import { KIT_MATRIX, KIT_MONGO, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { grantActive } from '../../shared/grant-input';
import { grantTargetFilter, grantTargets, readableChapterFilter, readFilter } from './access';
import { CHAPTERS_COLLECTION, type AccessGrantDocument, type ChapterDocument } from './chapter';
import { GroupDirectory } from './ports';

/** Why somebody may open a chapter (#1061, AUTH-029): one grant's target and, for a course's grant, the course. */
export interface AccessSource {
  readonly kind: 'everyone' | 'group' | 'person';
  readonly groupId: string | null;
  readonly courseId: string | null;
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
}

export type AccessStatus = 'open' | 'upcoming' | 'ended';

export interface AccessItem {
  readonly id: string;
  readonly name: string;
  readonly status: AccessStatus;
  readonly sources: readonly AccessSource[];
}

/** Open items and the others (upcoming, ended lately), each at most `limit`, with how many there are in all. */
export interface AccessList {
  readonly openTotal: number;
  readonly otherTotal: number;
  readonly elements: readonly AccessItem[];
}

/** What of a chapter's grants concerns one person: the projection leaves everybody else's in the database. */
type Granted = Pick<ChapterDocument, '_id' | 'name' | 'accessGrants'>;

/**
 * What a person can open and why, for the administrator (AUTH-029). Whether a chapter is open is the answer of the list
 * of chapters asked as that person (`readableChapterFilter` + `readFilter`, CRS-002, CRS-016); the sources are the
 * chapter's own grants, which also carry those of courses (`origin`). Never returned to the person themselves.
 */
@Injectable()
export class ChapterAccessSources {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    private readonly groups: GroupDirectory,
  ) {}

  private get collection() {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  /** The chapters `person` can open, and those a grant opens later or opened until `endedSince` or after. */
  async list(person: Principal, limit: number, endedSince: Date): Promise<AccessList> {
    const q = await this.query(person, endedSince);
    const page = (where: Filter<ChapterDocument>) =>
      this.collection.find(where, { projection: q.projection }).sort({ nameKey: 1, _id: 1 }).limit(limit).toArray();
    const [open, openTotal, other, otherTotal] = await Promise.all([
      page(q.open),
      this.collection.countDocuments(q.open),
      page(q.other),
      this.collection.countDocuments(q.other),
    ]);
    return {
      openTotal,
      otherTotal,
      elements: [...open.map((d) => q.item(d, true)), ...other.map((d) => q.item(d, false))],
    };
  }

  /** As `list`, for the chapters among `ids` only (those of quizzes); the others are not in the map. */
  async of(person: Principal, ids: readonly string[], endedSince: Date): Promise<ReadonlyMap<string, AccessItem>> {
    if (ids.length === 0) return new Map();
    const q = await this.query(person, endedSince);
    const among = (where: Filter<ChapterDocument>) =>
      this.collection.find({ $and: [where, { _id: { $in: [...ids] } }] }, { projection: q.projection }).toArray();
    const [open, other] = await Promise.all([among(q.open), among(q.other)]);
    return new Map(
      [...open.map((d) => q.item(d, true)), ...other.map((d) => q.item(d, false))].map((item) => [item.id, item]),
    );
  }

  private async query(person: Principal, endedSince: Date) {
    const groupIds = await this.groups.groupIdsOf(person.sub);
    const now = new Date();
    const readable = readFilter(readableChapterFilter(this.matrix, person), person, groupIds, now);
    // A person who may read nothing at all has no open chapter.
    const open: Filter<ChapterDocument> = readable ?? { _id: { $in: [] } };
    const other = {
      $and: [
        { state: 'published' },
        { $nor: [open] },
        {
          accessGrants: {
            $elemMatch: {
              $and: [
                grantTargetFilter(person, groupIds),
                { $or: [{ validFrom: { $gt: now } }, { validTo: { $gte: endedSince, $lt: now } }] },
              ],
            },
          },
        },
      ],
    } as Filter<ChapterDocument>;
    const theirs: Document = {
      $filter: {
        input: '$accessGrants',
        as: 'g',
        cond: {
          $or: [
            { $eq: ['$$g.target.type', 'all-authenticated'] },
            { $eq: ['$$g.target.userId', { $literal: person.sub }] },
            { $in: ['$$g.target.groupId', { $literal: [...groupIds] }] },
          ],
        },
      },
    };
    const item = (doc: Granted, isOpen: boolean): AccessItem => {
      const grants = doc.accessGrants.filter((g) => grantTargets(g, person, groupIds));
      if (isOpen)
        return named(
          doc,
          'open',
          grants.filter((g) => grantActive(g, now)),
        );
      const upcoming = grants.filter((g) => g.validFrom !== null && g.validFrom > now);
      if (upcoming.length > 0) return named(doc, 'upcoming', upcoming);
      return named(
        doc,
        'ended',
        grants.filter((g) => g.validTo !== null && g.validTo < now && g.validTo >= endedSince),
      );
    };
    return { open, other, projection: { name: 1, accessGrants: theirs }, item };
  }
}

const named = (doc: Granted, status: AccessStatus, grants: readonly AccessGrantDocument[]): AccessItem => ({
  id: doc._id,
  name: doc.name,
  status,
  sources: sources(status, grants),
});

/** One source per target and course: the one that lasts longest (upcoming: starts first). */
function sources(status: AccessStatus, grants: readonly AccessGrantDocument[]): AccessSource[] {
  const end = (s: AccessSource) => s.validTo?.getTime() ?? Infinity;
  const start = (s: AccessSource) => s.validFrom?.getTime() ?? -Infinity;
  const better = (a: AccessSource, b: AccessSource) => (status === 'upcoming' ? start(a) < start(b) : end(a) > end(b));
  const found = new Map<string, AccessSource>();
  for (const g of grants) {
    const source: AccessSource = {
      kind: g.target.type === 'group' ? 'group' : g.target.type === 'user' ? 'person' : 'everyone',
      groupId: g.target.groupId ?? null,
      courseId: g.origin.type === 'course' ? (g.origin.courseId ?? null) : null,
      validFrom: g.validFrom,
      validTo: g.validTo,
    };
    const key = JSON.stringify([source.kind, source.groupId, source.courseId]);
    const held = found.get(key);
    if (held === undefined || better(source, held)) found.set(key, source);
  }
  return [...found.values()];
}
