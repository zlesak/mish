import { Inject, Injectable } from '@nestjs/common';
import type { Filter, FindOptions } from 'mongodb';
import type { ChapterContent } from '@mish/content';
import { KIT_MATRIX, type PendingFilter, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { filterNeedsGroups, ownOrSharedFilter, readableChapterFilter, readFilter, shareableBy } from './access';
import {
  LIST_PROJECTION,
  toQuickView,
  type ChapterDocument,
  type PublicationState,
  type QuickChapterView,
} from './chapter';
import { ChaptersService } from './chapters.service';
import { ReadingService } from './reading/reading.service';
import { GroupDirectory } from './ports';

/** What the search index reads of a chapter (R26): the current primary data, never an event's copy. */
export interface ChapterForIndex {
  readonly id: string;
  readonly name: string;
  readonly state: PublicationState;
  readonly version: number;
  readonly content: ChapterContent;
}

/** Whether the caller may join something of theirs to a chapter; `not-found` = it does not exist or they can't read it. */
export type ChapterJoinRight = 'allowed' | 'not-shared' | 'not-found';

/**
 * Public API of `chapters` for other modules (AR-03, ADR 0005 R26): `search` rebuilds its index from primary data and
 * filters its hits by the caller's read access as getChapter (`readableChapterFilter`, matrix `chapter.read-*`).
 *
 * `iterateChaptersForIndex` and `getChapterForIndex` read without authorization: they feed the search index (the
 * consumer and the reindex job), never an HTTP response. Anything a user sees goes through `filterReadable` or
 * `readableQuickChapters`, which read as getChapter (`readableChapterFilter` + `readFilter` of access.ts).
 */
export abstract class ChaptersPublicApi {
  /** Every chapter (any state), one at a time, for `reindexSearch`. */
  abstract iterateChaptersForIndex(): AsyncIterable<ChapterForIndex>;
  /** One chapter's current data for the search consumer; null = it does not exist (any more). */
  abstract getChapterForIndex(id: string): Promise<ChapterForIndex | null>;
  /** The ids among `ids` the caller may read, in the order of `ids`, each once. */
  abstract filterReadable(principal: Principal, ids: readonly string[]): Promise<string[]>;
  /**
   * `searchChapters`: the chapters among `ids` the caller may read, as QuickChapter, sorted by name. `filter` is the
   * guard's pending filter of the route (`@ListFilter()`, the actions `chapter.read-*`, the same as getChapter and `readableChapterFilter`).
   */
  /**
   * id → name of existing chapters among `ids` (any state), without authorization, like ModelsPublicApi.getModelNames:
   * `quizzes` stores the chapter's name with a quiz (QZ-004) and checks that the chapter exists. Missing and invalid ids
   * are left out. At most CHAPTER_NAMES_LIMIT distinct ids per call (more is a programming error: throws).
   */
  abstract getChapterNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** May the caller join something of theirs to the chapter now (QZ-091): the rule of `listChapters?shareable=true`. */
  abstract joinRight(principal: Principal, id: string): Promise<ChapterJoinRight>;
  abstract readableQuickChapters(
    filter: PendingFilter,
    principal: Principal,
    ids: readonly string[],
  ): Promise<QuickChapterView[]>;
  /** Erases the reading progress of `sub` (#110, R56). Idempotent. */
  abstract erase(sub: string): Promise<void>;
}

/** Bound of getChapterNames (one `$in` query). */
export const CHAPTER_NAMES_LIMIT = 1000;

const INDEX_PROJECTION = { name: 1, state: 1, version: 1, content: 1 } as const;
const forIndex = (doc: Pick<ChapterDocument, '_id' | 'name' | 'state' | 'version' | 'content'>): ChapterForIndex => ({
  id: doc._id,
  name: doc.name,
  state: doc.state,
  version: doc.version,
  content: doc.content,
});

@Injectable()
export class ChaptersPublicApiImpl extends ChaptersPublicApi {
  constructor(
    private readonly chapters: ChaptersService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    private readonly reading: ReadingService,
    private readonly groups: GroupDirectory,
  ) {
    super();
  }

  erase(sub: string): Promise<void> {
    return this.reading.erase(sub);
  }

  async *iterateChaptersForIndex(): AsyncIterable<ChapterForIndex> {
    const cursor = this.chapters.collection.find({}, { projection: INDEX_PROJECTION }).sort({ _id: 1 });
    for await (const doc of cursor) yield forIndex(doc);
  }

  async getChapterForIndex(id: string): Promise<ChapterForIndex | null> {
    const doc = await this.chapters.collection.findOne({ _id: id }, { projection: INDEX_PROJECTION });
    return doc === null ? null : forIndex(doc);
  }

  async getChapterNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const unique = [...new Set(ids)].filter((id) => typeof id === 'string');
    if (unique.length > CHAPTER_NAMES_LIMIT)
      throw new Error(`getChapterNames takes at most ${CHAPTER_NAMES_LIMIT} ids`);
    if (unique.length === 0) return new Map();
    const docs = await this.chapters.collection.find({ _id: { $in: unique } }, { projection: { name: 1 } }).toArray();
    return new Map(docs.map((d) => [d._id, d.name]));
  }

  async filterReadable(principal: Principal, ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    const filter = readableChapterFilter(this.matrix, principal);
    const readable = await this.readable(filter, principal, unique, { projection: { _id: 1 } });
    const set = new Set(readable.map((d) => d._id));
    return unique.filter((id) => set.has(id));
  }

  async joinRight(principal: Principal, id: string): Promise<ChapterJoinRight> {
    if ((await this.filterReadable(principal, [id])).length === 0) return 'not-found';
    const shareable = shareableBy(this.matrix, principal);
    if (shareable === 'all') return 'allowed';
    if (shareable === 'none') return 'not-shared';
    const own = await this.chapters.collection.countDocuments({
      $and: [{ _id: id }, ownOrSharedFilter(principal.sub)],
    });
    return own > 0 ? 'allowed' : 'not-shared';
  }

  async readableQuickChapters(
    filter: PendingFilter,
    principal: Principal,
    ids: readonly string[],
  ): Promise<QuickChapterView[]> {
    const docs = await this.readable(filter, principal, [...new Set(ids)], {
      projection: LIST_PROJECTION,
      sort: { nameKey: 1, _id: 1 },
    });
    return docs.map((d) => toQuickView(d));
  }

  /**
   * The one access definition of every user-facing read here: the matrix filter (CRS-001/002, R35, D7) turned into a
   * query by `readFilter`, exactly as `ChapterListing.list` does, AND the given ids.
   */
  private async readable(
    filter: PendingFilter,
    principal: Principal,
    ids: readonly string[],
    options: FindOptions,
  ): Promise<ChapterDocument[]> {
    if (ids.length === 0) return [];
    // CRS-016: the caller's groups on this request, only when the filter can depend on them (S6).
    const groupIds = filterNeedsGroups(filter) ? await this.groups.groupIdsOf(principal.sub) : [];
    const access = readFilter(filter, principal, groupIds, new Date());
    if (access === null) return [];
    const where: Filter<ChapterDocument> = { $and: [access, { _id: { $in: [...ids] } }] };
    return this.chapters.collection.find(where, options).toArray();
  }
}
