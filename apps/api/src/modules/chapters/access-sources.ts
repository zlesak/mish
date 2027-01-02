import { Inject, Injectable } from '@nestjs/common';
import type { Filter, MongoClient } from 'mongodb';
import { KIT_MATRIX, KIT_MONGO, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { grantActive } from '../../shared/grant-input';
import { grantTargetExpression, grantTargetFilter, grantTargets, readableChapterFilter, readFilter } from './access';
import { CHAPTERS_COLLECTION, type AccessGrantDocument, type ChapterDocument } from './chapter';
import { GroupDirectory } from './ports';
import { PublicSampleService } from './sample/sample.service';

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
  /** An open item that closes and opens again: when it does. */
  readonly againFrom: Date | null;
  readonly sources: readonly AccessSource[];
}

/** Open items and the others (upcoming, ended lately), each at most `limit`, with how many there are in all. */
export interface AccessList {
  readonly openTotal: number;
  readonly otherTotal: number;
  readonly elements: readonly AccessItem[];
}

/** The chapters as one person has them at one moment. */
export interface ChapterAccessView {
  /** The chapters they can open, and those a grant opens later or opened since `endedSince`. */
  list(limit: number): Promise<AccessList>;
  /** Which of `ids` are open and which are among the others; ids only, whatever their number. */
  split(ids: readonly string[]): Promise<{ open: string[]; other: string[] }>;
  /** The items among `ids`; the rest is not in the map. */
  of(ids: readonly string[]): Promise<ReadonlyMap<string, AccessItem>>;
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
    private readonly sample: PublicSampleService,
  ) {}

  private get collection() {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  /** The chapter everybody can read as the public sample, whatever its grants; null when there is none. */
  async publicSample(): Promise<{ id: string; name: string } | null> {
    const chapter = await this.sample.current();
    return chapter === null ? null : { id: chapter._id, name: chapter.name };
  }

  async view(person: Principal, endedSince: Date): Promise<ChapterAccessView> {
    const groupIds = await this.groups.groupIdsOf(person.sub);
    const now = new Date();
    const readable = readFilter(readableChapterFilter(this.matrix, person), person, groupIds, now);
    // A person who may read nothing at all has no open chapter.
    const open: Filter<ChapterDocument> = readable ?? { _id: { $in: [] } };
    // Each kind of "not now" once, as a query and for one grant.
    const later = {
      where: { validFrom: { $gt: now } },
      holds: (g: AccessGrantDocument) => g.validFrom !== null && g.validFrom > now,
    };
    const lately = {
      where: { validTo: { $gte: endedSince, $lt: now } },
      holds: (g: AccessGrantDocument) => g.validTo !== null && g.validTo >= endedSince && g.validTo < now,
    };
    const other = {
      $and: [
        { state: 'published' },
        { $nor: [open] },
        {
          accessGrants: {
            $elemMatch: { $and: [grantTargetFilter(person, groupIds), { $or: [later.where, lately.where] }] },
          },
        },
      ],
    } as Filter<ChapterDocument>;
    const projection = {
      name: 1,
      accessGrants: {
        $filter: { input: '$accessGrants', as: 'g', cond: grantTargetExpression('$$g', person, groupIds) },
      },
    };
    const item = (doc: Granted, isOpen: boolean): AccessItem => {
      const grants = doc.accessGrants.filter((g) => grantTargets(g, person, groupIds));
      const base = { id: doc._id, name: doc.name, againFrom: null };
      if (isOpen) {
        const { held, againFrom } = continuous(grants, now);
        return { ...base, status: 'open', againFrom, sources: sources('open', held) };
      }
      const upcoming = grants.filter(later.holds);
      if (upcoming.length > 0) return { ...base, status: 'upcoming', sources: sources('upcoming', upcoming) };
      return { ...base, status: 'ended', sources: sources('ended', grants.filter(lately.holds)) };
    };
    const find = (where: Filter<ChapterDocument>) => this.collection.find(where, { projection });
    const among = (where: Filter<ChapterDocument>, ids: readonly string[]) => ({
      $and: [where, { _id: { $in: [...ids] } }],
    });
    return {
      list: async (limit) => {
        const page = (where: Filter<ChapterDocument>) =>
          find(where).sort({ nameKey: 1, _id: 1 }).limit(limit).toArray();
        const [opened, openTotal, others, otherTotal] = await Promise.all([
          page(open),
          this.collection.countDocuments(open),
          page(other),
          this.collection.countDocuments(other),
        ]);
        return {
          openTotal,
          otherTotal,
          elements: [...opened.map((d) => item(d, true)), ...others.map((d) => item(d, false))],
        };
      },
      split: async (ids) => {
        const idsOf = async (where: Filter<ChapterDocument>) =>
          (await this.collection.find(among(where, ids), { projection: { _id: 1 } }).toArray()).map((d) => d._id);
        const [opened, others] = await Promise.all([idsOf(open), idsOf(other)]);
        return { open: opened, other: others };
      },
      of: async (ids) => {
        if (ids.length === 0) return new Map();
        const [opened, others] = await Promise.all([
          find(among(open, ids)).toArray(),
          find(among(other, ids)).toArray(),
        ]);
        return new Map(
          [...opened.map((d) => item(d, true)), ...others.map((d) => item(d, false))].map((i) => [i.id, i]),
        );
      },
    };
  }
}

const startOf = (g: { validFrom: Date | null }) => g.validFrom?.getTime() ?? -Infinity;
const endOf = (g: { validTo: Date | null }) => g.validTo?.getTime() ?? Infinity;

/**
 * Whether `next` starts without a break after `end`. Bounds are inclusive and the pickers give "to" the last
 * millisecond of a day and "from" the first of the next one, so one millisecond between them is no break.
 */
const joins = (end: number, next: { validFrom: Date | null }) => startOf(next) <= end + 1;

/**
 * The grants that keep an open chapter open without a break (the one holding now and those that take over before it
 * ends), and when it opens again after the first break.
 */
function continuous(
  grants: readonly AccessGrantDocument[],
  now: Date,
): { held: AccessGrantDocument[]; againFrom: Date | null } {
  const held = grants.filter((g) => grantActive(g, now));
  let end = Math.max(...held.map(endOf));
  for (const g of grants.filter((g) => startOf(g) > now.getTime()).sort((a, b) => startOf(a) - startOf(b))) {
    if (!joins(end, g)) return { held, againFrom: g.validFrom };
    held.push(g);
    end = Math.max(end, endOf(g));
  }
  return { held, againFrom: null };
}

/**
 * Sources per target and course. Open: each unbroken stretch of its own grants, so that no source says longer than it
 * gives; upcoming: the one that starts first; ended: the one that ended last.
 */
function sources(status: AccessStatus, grants: readonly AccessGrantDocument[]): AccessSource[] {
  const found = new Map<string, AccessSource[]>();
  for (const g of [...grants].sort((a, b) => startOf(a) - startOf(b))) {
    const source: AccessSource = {
      kind: g.target.type === 'group' ? 'group' : g.target.type === 'user' ? 'person' : 'everyone',
      groupId: g.target.groupId ?? null,
      courseId: g.origin.type === 'course' ? (g.origin.courseId ?? null) : null,
      validFrom: g.validFrom,
      validTo: g.validTo,
    };
    const key = JSON.stringify([source.kind, source.groupId, source.courseId]);
    const stretches = found.get(key);
    const last = stretches?.at(-1);
    if (stretches === undefined || last === undefined) found.set(key, [source]);
    else if (status === 'open') {
      if (!joins(endOf(last), source)) stretches.push(source);
      else if (endOf(source) > endOf(last)) stretches[stretches.length - 1] = { ...last, validTo: source.validTo };
    } else if (status === 'ended' && endOf(source) > endOf(last)) stretches[0] = source;
  }
  return [...found.values()].flat();
}
