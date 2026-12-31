import { Inject, Injectable } from '@nestjs/common';
import type { Collection, Filter, MongoClient, Sort } from 'mongodb';
import { normalizeSearchText } from '@mish/content';
import { KIT_MONGO, type PendingFilter, type Principal } from '@mish/service-kit';
import { literalRegex } from '../../shared/query-text';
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
    const and: Filter<ChapterDocument>[] = [access];
    // SRC-026 (R101): the course editor's picker – the caller's own chapters and the ones shared with her.
    if (shareable === 'mine')
      and.push({ $or: [{ ownerId: principal.sub }, { 'collaborators.userId': principal.sub }] });
    // `name` and `searchText` both given = both apply (AND), neither silently wins (DEVCR-M2-5 NIT4).
    // SRC-008: every name is matched on its stored folded key, the typed text folded the same way and then escaped.
    const name = normalizeSearchText(query.name ?? '');
    if (name) and.push({ nameKey: { $regex: literalRegex(name) } });
    // SRC-007, R26: `searchText` = the name contains it (here, at once) OR the indexed text contains every word of it
    // (the `search` projection, after its consumer ran, AS-05). The ids come without authorization; the access filter
    // above and the other filters still apply to them.
    const searchText = query.searchText?.trim();
    const searchKey = normalizeSearchText(searchText ?? '');
    if (searchText && searchKey) {
      const ids = await this.search.matchChapterIds(searchText);
      and.push({ $or: [{ nameKey: { $regex: literalRegex(searchKey) } }, { _id: { $in: [...ids] } }] });
    }
    if (query.creatorId !== undefined) and.push({ creatorId: { $in: query.creatorId } });
    const creatorName = normalizeSearchText(query.creatorName ?? '');
    if (creatorName) and.push({ creatorNameKey: { $regex: literalRegex(creatorName) } });
    if (query.ownerId !== undefined) and.push({ ownerId: query.ownerId });
    if (query.state !== undefined) and.push({ state: query.state });
    if (query.modelId !== undefined) and.push({ modelIds: { $in: query.modelId } });
    // CH-039 (PV-8): the stored projection; the caller's filter is then chapter.list-issues' alone (the controller).
    if (query.hasIssues === true) and.push({ issueCount: { $gt: 0 } });
    if (query.modelName !== undefined && normalizeSearchText(query.modelName)) {
      const ids = await this.models.findModelIdsByName(query.modelName.trim());
      if (ids.length === 0) return empty;
      and.push({ modelIds: { $in: [...ids] } });
    }
    const range = (from?: string, to?: string) => ({
      ...(from === undefined ? {} : { $gte: new Date(from) }),
      ...(to === undefined ? {} : { $lte: new Date(to) }),
    });
    if (query.createdFrom !== undefined || query.createdTo !== undefined) {
      and.push({ created: range(query.createdFrom, query.createdTo) });
    }
    if (query.updatedFrom !== undefined || query.updatedTo !== undefined) {
      and.push({ updated: range(query.updatedFrom, query.updatedTo) });
    }
    const where: Filter<ChapterDocument> = and.length === 1 ? and[0]! : { $and: and };
    const dir = query.sortDir === 'asc' ? 1 : -1;
    const field =
      query.sortBy === 'name' ? 'nameKey' : query.sortBy === 'creatorName' ? 'creatorNameKey' : query.sortBy;
    const sort: Sort = { [field]: dir, _id: dir };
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
