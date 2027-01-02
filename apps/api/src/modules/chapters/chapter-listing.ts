import { Inject, Injectable } from '@nestjs/common';
import type { Collection, MongoClient, Sort } from 'mongodb';
import { normalizeSearchText } from '@mish/content';
import { KIT_MONGO, type PendingFilter, type Principal } from '@mish/service-kit';
import { listSort } from '../../shared/list-query';
import { ModelsPublicApi } from '../models';
import { filterNeedsGroups, readFilter } from './access';
import {
  CHAPTERS_COLLECTION,
  LIST_PROJECTION,
  toQuickView,
  type ChapterDocument,
  type ListQuery,
  type QuickChapterView,
} from './chapter';
import { chapterFilter } from './list-query';
import { withModelPictures } from './model-pictures';
import { ChapterTextSearch, GroupDirectory } from './ports';

/**
 * `listChapters?shareable=true` (SRC-026, ADR 0010 R101), decided by the controller from the matrix: `all` = no
 * narrowing (the admin adds any chapter), `mine` = the caller's own and shared chapters (a teacher), `none` = nothing
 * (a student).
 */
export type Shareable = 'all' | 'mine' | 'none';

/** The list of chapters (`listChapters`): what the caller may read, narrowed, sorted, counted and paged. */
@Injectable()
export class ChapterListing {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly models: ModelsPublicApi,
    private readonly search: ChapterTextSearch,
    private readonly groups: GroupDirectory,
  ) {}

  private get collection(): Collection<ChapterDocument> {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  /**
   * listChapters: the access filter from the matrix (CRS-001/002, R35, D7) is part of the query, so inaccessible
   * chapters are left out of the elements *and* of `total` (#91 F34); no 403.
   */
  async list(
    query: ListQuery,
    filter: PendingFilter,
    principal: Principal,
    shareable: Shareable = 'all',
  ): Promise<{ total: number; page: number; elements: QuickChapterView[] }> {
    const empty = { total: 0, page: query.page, elements: [] };
    if (shareable === 'none') return empty;
    // CRS-016: the caller's groups on this request (S6), only when the access filter can depend on them.
    const groupIds = filterNeedsGroups(filter) ? await this.groups.groupIdsOf(principal.sub) : [];
    const access = readFilter(filter, principal, groupIds, new Date());
    if (access === null) return empty;
    // SRC-007: the index is asked only when the typed text has a word to look for.
    const searchText = query.searchText?.trim();
    const textIds =
      searchText && normalizeSearchText(searchText) ? await this.search.matchChapterIds(searchText) : undefined;
    let namedModelIds: readonly string[] | undefined;
    if (query.modelName !== undefined && normalizeSearchText(query.modelName)) {
      namedModelIds = await this.models.findModelIdsByName(query.modelName.trim());
      if (namedModelIds.length === 0) return empty;
    }
    const sharedWith = shareable === 'mine' ? principal.sub : undefined;
    const where = chapterFilter(query, { access, sharedWith, textIds, namedModelIds });
    const sort: Sort = listSort(query);
    const [docs, total] = await Promise.all([
      this.collection
        .find(where, { projection: LIST_PROJECTION })
        .sort(sort)
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    const view = (d: ChapterDocument) =>
      query.hasIssues === true
        ? { ...toQuickView(d, principal), issueCount: d.issueCount ?? 0 }
        : toQuickView(d, principal);
    const elements = await withModelPictures(this.models, principal, docs.map(view));
    return { total, page: query.page, elements };
  }
}
