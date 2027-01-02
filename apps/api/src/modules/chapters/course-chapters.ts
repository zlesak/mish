import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { Filter, MongoClient } from 'mongodb';
import { KIT_MATRIX, KIT_MONGO, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { CourseChapterDirectory, type CourseChapterFacts } from '../courses';
import { filterNeedsGroups, groupGrantFilter, readableChapterFilter, readFilter } from './access';
import { CHAPTERS_COLLECTION, sharingIds, type ChapterDocument } from './chapter';

/**
 * The `courses` port CourseChapterDirectory (ADR 0009 R85, R86, PV-3): which chapters of a course a caller may read
 * (CRS-006, CRS-025, CRS-030) by the same access definition as listChapters and ChaptersPublicApi.filterReadable
 * (`readableChapterFilter` + `readFilter` of access.ts, D7, CRS-002, CRS-016), and the name, state, owner and collaborators of a
 * course's chapters (`Course.chapters`, the reach of a course grant, ADR 0010 R100, R101). The caller's groups come from `courses` itself (`groupIdsOf`), read at most once
 * per call and only when the filter depends on them (S6).
 */
@Injectable()
export class CourseChapterDirectoryImpl extends CourseChapterDirectory {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {
    super();
  }

  private get collection() {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  async readableChapterIds(
    principal: Principal,
    ids: readonly string[],
    groupIdsOf: () => Promise<readonly string[]>,
  ): Promise<ReadonlySet<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const filter = readableChapterFilter(this.matrix, principal);
    const groupIds = filterNeedsGroups(filter) ? await groupIdsOf() : [];
    const access = readFilter(filter, principal, groupIds, new Date());
    if (access === null) return new Set();
    const where: Filter<ChapterDocument> = { $and: [access, { _id: { $in: unique } }] };
    const docs = await this.collection.find(where, { projection: { _id: 1 } }).toArray();
    return new Set(docs.map((d) => d._id));
  }

  async openedToGroup(
    principal: Principal,
    groupId: string,
    groupIdsOf: () => Promise<readonly string[]>,
    limit: number,
  ): Promise<readonly { id: string; name: string }[]> {
    const filter = readableChapterFilter(this.matrix, principal);
    const groupIds = filterNeedsGroups(filter) ? await groupIdsOf() : [];
    const now = new Date();
    const access = readFilter(filter, principal, groupIds, now);
    if (access === null) return [];
    const where: Filter<ChapterDocument> = { $and: [access, { state: 'published' }, groupGrantFilter(groupId, now)] };
    const docs = await this.collection
      .find(where, { projection: { name: 1 } })
      .sort({ name: 1, _id: 1 })
      .collation({ locale: 'cs' })
      .limit(limit)
      .toArray();
    return docs.map((d) => ({ id: d._id, name: d.name }));
  }

  async chapterFacts(ids: readonly string[], withGrants = false): Promise<ReadonlyMap<string, CourseChapterFacts>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const docs = await this.collection
      .find(
        { _id: { $in: unique } },
        { projection: { name: 1, state: 1, ownerId: 1, collaborators: 1, ...(withGrants ? { accessGrants: 1 } : {}) } },
      )
      .toArray();
    return new Map(
      docs.map((d) => [
        d._id,
        {
          id: d._id,
          name: d.name,
          state: d.state,
          ownerId: d.ownerId,
          collaboratorIds: sharingIds(d),
          ...(withGrants
            ? {
                grants: d.accessGrants.map(({ target, validFrom, validTo, origin }) => ({
                  target,
                  validFrom,
                  validTo,
                  courseId: origin.type === 'course' ? (origin.courseId ?? null) : null,
                })),
              }
            : {}),
        },
      ]),
    );
  }
}

/**
 * Provides CourseChapterDirectory app-wide. Global, so CoursesModule gets it without importing `chapters` (which imports
 * `courses` for group membership): the dependencies stay one-way (chapters → courses), as ModelChapterAreaLinksModule
 * does for `models`. Depends only on Mongo and the matrix; ChaptersModule imports it, so every composition with
 * `chapters` has it (CoursesModule alone needs it imported, as in a test).
 */
@Global()
@Module({
  providers: [{ provide: CourseChapterDirectory, useClass: CourseChapterDirectoryImpl }],
  exports: [CourseChapterDirectory],
})
export class CourseChaptersModule {}
