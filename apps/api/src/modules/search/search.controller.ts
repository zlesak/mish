import { Controller, Get, HttpCode, Inject, Post, Query, Res, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  CurrentPrincipal,
  ListFilter,
  KIT_AUDIT,
  KIT_CONFIG,
  Operation,
  ProblemException,
  type AppConfig,
  type AuditLog,
  type PendingFilter,
  type Principal,
} from '@mish/service-kit';
import { searchWords } from '@mish/content';
import { ChaptersPublicApi, ChapterTextSearch, type QuickChapterView } from '../chapters';
import { operationLocation, type OperationView } from '../operations';
import { OwnerNamesInterceptor } from '../users';
import { queryText } from '../../shared/query-text';
import { ReindexService } from './reindex.service';
import { SnippetService } from './snippets.service';
import type { SearchSnippet } from './snippets';

/** SRC-025: hits per search, the default and the most `limit` allows. */
export const SEARCH_LIMIT = 50;

export const searchQuerySchema = z.object({
  q: queryText(500),
  limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT).default(SEARCH_LIMIT),
});

/** search.yaml `ChapterSearchHit`. */
export type ChapterSearchHit = QuickChapterView & { readonly snippets: SearchSnippet[] };

/**
 * docs/api/search.yaml. The index only proposes ids; what a caller sees is decided by `chapters`
 * (`readableQuickChapters` with the route's filter, as getChapter: the same actions as `readableChapterFilter`), so the index never decides access.
 */
@Controller('search')
export class SearchController {
  constructor(
    private readonly index: ChapterTextSearch,
    private readonly chapters: ChaptersPublicApi,
    private readonly reindex: ReindexService,
    private readonly snippets: SnippetService,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  /**
   * searchChapters: every word of `q` in the name or text (SRC-001..008), readable chapters only, sorted by name. In
   * this order (PV-11): the index's ids → the access filter of `chapters` → the first `limit` (SRC-025) → snippets of
   * those only (SRC-024). Neither the limit nor the snippets ever see a chapter the caller may not read.
   */
  @Get('chapters')
  @UseInterceptors(OwnerNamesInterceptor)
  // The guard's access conditions (published, grant, owner) are applied by ChaptersPublicApi.readableQuickChapters.
  @Operation('searchChapters', { filter: true })
  async searchChapters(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ChapterSearchHit[]> {
    const parsed = searchQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? 'q'), code: i.code.toUpperCase() })),
      });
    }
    const { q, limit } = parsed.data;
    const ids = await this.index.matchChapterIds(q);
    const readable = (await this.chapters.readableQuickChapters(filter, principal, ids)).slice(0, limit);
    const snippets = await this.snippets.forReadable(
      readable.map((chapter) => ({ id: chapter.id, version: chapter.version })),
      searchWords(q),
    );
    return readable.map((chapter) => ({ ...chapter, snippets: snippets.get(chapter.id) ?? [] }));
  }

  /** reindexSearch (admin): 202 with the `search-reindex` operation, a running one if there is one. */
  @Post('reindex')
  @HttpCode(202)
  @Operation('reindexSearch', { idempotency: 'required', audit: { action: 'reindex', entity: 'search-index' } })
  async reindexSearch(
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationView> {
    const view = await this.reindex.start(principal);
    this.audit.record({ action: 'reindex', outcome: 'success', entity: { type: 'search-index', id: 'chapters' } });
    res.setHeader('Location', operationLocation(view.id));
    if (view.state === 'queued' || view.state === 'running')
      res.setHeader('Retry-After', String(this.config.OPERATION_POLL_S));
    return view;
  }
}
