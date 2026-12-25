import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ClientSession, Collection, Document } from 'mongodb';
import { MongoClient } from 'mongodb';
import {
  err,
  isDuplicateKey,
  KIT_MATRIX,
  KIT_MONGO,
  LearningEventPublisher,
  ok,
  type AppError,
  type PermissionMatrix,
  type Principal,
  type Result,
} from '@mish/service-kit';
import { filterNeedsGroups, readableChapterFilter, readFilter } from '../access';
import { toQuickView, type ChapterDocument, type QuickChapterView } from '../chapter';
import { ChaptersService } from '../chapters.service';
import { withModelPictures } from '../model-pictures';
import { ModelsPublicApi } from '../../models';
import { GroupDirectory } from '../ports';
import { isLearner, readingRecords } from './learning';
import {
  MAX_READ_SUBCHAPTERS,
  READING_COLLECTION,
  readingId,
  subchapterIdsOf,
  toProgressView,
  type ReadingChapterView,
  type ReadingDocument,
  type ReadingListQuery,
  type ReadingProgressView,
  type ReadingUpdate,
} from './reading';

/** The newest rows of one student that `counts` (AN-6) looks at. */
const SUMMARY_ROWS = 500;

/**
 * Reading progress (#88, R56). Authorization happened in the guard (matrix `chapter.reading-progress*`: only the caller's
 * own row is ever addressed, there is no operation that takes a user id, CH-032); the domain rules come here.
 */
@Injectable()
export class ReadingService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    private readonly chapters: ChaptersService,
    private readonly groups: GroupDirectory,
    private readonly models: ModelsPublicApi,
    // ADR 0008 R72: learning events go through the kit's publisher, which the global `analytics` module provides in
    // the app. Optional only so module tests that never look at analytics need not provide it; absent = no records.
    @Optional() private readonly learning?: LearningEventPublisher,
  ) {}

  private get collection(): Collection<ReadingDocument> {
    return this.mongo.db().collection<ReadingDocument>(READING_COLLECTION);
  }

  /** getChapterReadingProgress: no stored progress is a 200 with an empty one. */
  async get(doc: ChapterDocument, principal: Principal): Promise<ReadingProgressView> {
    const stored = await this.collection.findOne({ _id: readingId(principal.sub, doc._id) });
    return toProgressView(doc._id, stored, subchapterIdsOf(doc));
  }

  /**
   * updateChapterReadingProgress: a union, not a replacement. ONE conditional pipeline update (upsert), nothing else is
   * called (R56): `subchapterId` becomes the last one; with `read` it is added to the read ones unless it is there or 500
   * are stored (then the answer is still 200 and nothing is added); at the limit, ids no longer in the content are
   * dropped first.
   * Atomic per document, so concurrent writes of different subchapters never lose one (`$addToSet` semantics).
   *
   * CH-036: for a learner with collection on, the same update runs in a transaction that first reads the row and then
   * writes the learning records (AN-010, AN-011) next to it, so a record exists exactly when the write committed
   * (AN-014). Concurrent first writes conflict on the row and are retried by the driver, which re-reads it – one
   * opening, one completion. Everyone else keeps the single update without a transaction (nothing to emit).
   */
  async put(
    doc: ChapterDocument,
    principal: Principal,
    body: ReadingUpdate,
  ): Promise<Result<ReadingProgressView, AppError>> {
    const existing = subchapterIdsOf(doc);
    if (!existing.includes(body.subchapterId)) {
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/subchapterId', code: 'SUBCHAPTER_NOT_FOUND' }] });
    }
    const sub = { $literal: body.subchapterId };
    // CH-030 (#234): only subchapters of the current content count toward the 500. Once 500 are stored, the ids of
    // subchapters deleted since (ignored on output anyway, CH-032) are dropped before the limit is checked, so they can
    // never fill it. Only then: below the limit they cost nothing, and the intersection is a hash set operation, linear
    // in the stored ids plus the content's subchapters (bounded by the 2 MiB document), not their product.
    const saved = { $ifNull: ['$readSubchapterIds', []] };
    const current = {
      $cond: [
        { $gte: [{ $size: saved }, MAX_READ_SUBCHAPTERS] },
        { $setIntersection: [saved, { $literal: existing }] },
        saved,
      ],
    };
    const readSubchapterIds = body.read
      ? {
          $let: {
            vars: { current },
            in: {
              $cond: [
                { $or: [{ $in: [sub, '$$current'] }, { $gte: [{ $size: '$$current' }, MAX_READ_SUBCHAPTERS] }] },
                '$$current',
                { $concatArrays: ['$$current', [sub]] },
              ],
            },
          },
        }
      : current;
    const update: Document[] = [
      {
        $set: {
          userId: { $literal: principal.sub },
          chapterId: { $literal: doc._id },
          lastSubchapterId: sub,
          lastVisited: new Date(),
          readSubchapterIds,
        },
      },
    ];
    const filter = { _id: readingId(principal.sub, doc._id) };
    const learning = isLearner(principal) && this.learning !== undefined && (await this.learning.isEnabled());
    const write = (session?: ClientSession) =>
      this.collection.findOneAndUpdate(filter, update, {
        upsert: true,
        returnDocument: 'after',
        ...(session === undefined ? {} : { session }),
      });
    const once = learning ? () => this.writeWithRecords(principal, doc._id, body.subchapterId, filter, write) : write;
    let stored: ReadingDocument | null;
    try {
      stored = await once();
    } catch (e) {
      // Two first writes of the same row at once: the loser of the insert race simply updates the winner's row.
      if (!isDuplicateKey(e)) throw e;
      stored = await once();
    }
    return ok(toProgressView(doc._id, stored, existing));
  }

  /** The progress write and its learning records in one transaction (CH-036, AN-014). */
  private async writeWithRecords(
    principal: Principal,
    chapterId: string,
    subchapterId: string,
    filter: { _id: string },
    write: (session: ClientSession) => Promise<ReadingDocument | null>,
  ): Promise<ReadingDocument | null> {
    const session = this.mongo.startSession();
    try {
      return await session.withTransaction(async () => {
        const before = await this.collection.findOne(filter, {
          session,
          projection: { lastVisited: 1, readSubchapterIds: 1 },
        });
        const after = await write(session);
        if (after === null) throw new Error('reading progress upsert returned no row');
        for (const record of readingRecords(before, after, chapterId, subchapterId, after.lastVisited)) {
          await this.learning!.record(principal.sub, record, { session });
        }
        return after;
      });
    } finally {
      await session.endSession();
    }
  }

  /**
   * listChapterReadingProgress: the caller's chapters in progress, newest first. Access is the chapters' read filter
   * (`readableChapterFilter`, as getChapter, #374) applied to the chapter in the same aggregation, so a chapter the caller may no
   * longer read (draft again, grant expired, deleted) is left out of the elements *and* of `total` (S12, CH-032).
   */
  async list(
    query: ReadingListQuery,
    principal: Principal,
  ): Promise<{ total: number; page: number; elements: ReadingChapterView[] }> {
    const empty = { total: 0, page: query.page, elements: [] };
    const filter = readableChapterFilter(this.matrix, principal);
    // The caller's groups now (CRS-016), as listChapters reads them.
    const groupIds = filterNeedsGroups(filter) ? await this.groups.groupIdsOf(principal.sub) : [];
    const access = readFilter(filter, principal, groupIds, new Date());
    if (access === null) return empty;
    const [result] = await this.collection
      .aggregate<{ total: { n: number }[]; page: Pick<ReadingDocument, '_id' | 'chapterId'>[] }>([
        // Asked chapters are addressed by the caller's own row keys: the `_id` index, however many rows there are.
        {
          $match: {
            userId: principal.sub,
            ...(query.chapterId && { _id: { $in: query.chapterId.map((id) => readingId(principal.sub, id)) } }),
          },
        },
        { $sort: { lastVisited: -1, _id: 1 } },
        {
          $lookup: {
            from: 'chapters',
            localField: 'chapterId',
            foreignField: '_id',
            as: 'readable',
            pipeline: [{ $match: access }, { $project: { _id: 1 } }],
          },
        },
        { $match: { 'readable.0': { $exists: true } } },
        {
          $facet: {
            total: [{ $count: 'n' }],
            page: [{ $skip: query.page * query.size }, { $limit: query.size }, { $project: { chapterId: 1 } }],
          },
        },
      ])
      .toArray();
    const total = result?.total[0]?.n ?? 0;
    const pageIds = result?.page.map((r) => r.chapterId) ?? [];
    if (pageIds.length === 0) return { total, page: query.page, elements: [] };
    // At most 20 chapters: their content is read for the number of subchapters and to drop the ones that are gone.
    const [docs, rows] = await Promise.all([
      this.chapters.collection
        // The access filter again: a chapter turned back into a draft since the aggregation shows no title (NIT 4).
        .find(
          { $and: [access, { _id: { $in: pageIds } }] },
          { projection: { accessGrants: 0, subchapterModels: 0, mainAreas: 0, nameKey: 0, creatorNameKey: 0 } },
        )
        .toArray(),
      // By key: an index on the chapter would read every student's row of it.
      this.collection.find({ _id: { $in: pageIds.map((id) => readingId(principal.sub, id)) } }).toArray(),
    ]);
    const chapterById = new Map(docs.map((d) => [d._id, d]));
    const rowByChapter = new Map(rows.map((r) => [r.chapterId, r]));
    const elements = pageIds.flatMap((id) => {
      const chapter = chapterById.get(id);
      const row = rowByChapter.get(id);
      if (chapter === undefined || row === undefined) return []; // gone between the two reads
      const existing = subchapterIdsOf(chapter);
      const quick: QuickChapterView = toQuickView(chapter);
      return [{ chapter: quick, progress: toProgressView(id, row, existing), subchapterCount: existing.length }];
    });
    const pictured = await withModelPictures(
      this.models,
      principal,
      elements.map((element) => element.chapter),
    );
    return { total, page: query.page, elements: elements.map((e, i) => ({ ...e, chapter: pictured[i]! })) };
  }

  /**
   * AN-6 ("Moje studium"): how many of the caller's chapters are in progress and how many are completed. Only the
   * caller's own rows, and only chapters the caller may read now (the same `listChapters` access as `list`, so a draft or
   * a lapsed grant counts nowhere, S12). A chapter is completed when every subchapter of its CURRENT content is read
   * (ids deleted since are ignored, CH-032); in progress when something is read or a subchapter was opened but not all
   * are read; a chapter with no subchapters is neither. The newest SUMMARY_ROWS rows are looked at (a student has
   * nowhere near that many chapters); the chapters stream through one cursor so no more than one content is held.
   */
  async counts(principal: Principal): Promise<{ inProgress: number; completed: number }> {
    const none = { inProgress: 0, completed: 0 };
    const filter = readableChapterFilter(this.matrix, principal);
    const groupIds = filterNeedsGroups(filter) ? await this.groups.groupIdsOf(principal.sub) : [];
    const access = readFilter(filter, principal, groupIds, new Date());
    if (access === null) return none;
    const rows = await this.collection
      .find({ userId: principal.sub })
      .sort({ lastVisited: -1, _id: 1 })
      .limit(SUMMARY_ROWS)
      .toArray();
    if (rows.length === 0) return none;
    const byChapter = new Map(rows.map((r) => [r.chapterId, r]));
    const cursor = this.chapters.collection.find(
      { $and: [access, { _id: { $in: [...byChapter.keys()] } }] },
      { projection: { content: 1 } },
    );
    const counts = { ...none };
    for await (const chapter of cursor) {
      const row = byChapter.get(chapter._id);
      if (row === undefined) continue;
      const existing = subchapterIdsOf(chapter);
      if (existing.length === 0) continue;
      const progress = toProgressView(chapter._id, row, existing);
      if (progress.readSubchapterIds.length === existing.length) counts.completed += 1;
      else if (progress.readSubchapterIds.length > 0 || progress.lastSubchapterId !== null) counts.inProgress += 1;
    }
    return counts;
  }

  /** The user's erasure (#110, `ChaptersPublicApi.erase`): all progress of `sub`. Idempotent. */
  async erase(sub: string): Promise<void> {
    await this.collection.deleteMany({ userId: sub });
  }
}
