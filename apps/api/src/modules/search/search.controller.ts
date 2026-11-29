import { Controller, Get, HttpCode, Inject, Post, Query, Res } from '@nestjs/common';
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
import { ChaptersPublicApi, ChapterTextSearch, type QuickChapterView } from '../chapters';
import { operationLocation, type OperationView } from '../operations';
import { queryText } from '../../shared/query-text';
import { ReindexService } from './reindex.service';

const searchQuerySchema = z.object({ q: queryText(500) });

/**
 * docs/api/search.yaml. The index only proposes ids; what a caller sees is decided by `chapters`
 * (`readableQuickChapters`, the same access filter as listChapters), so the index never decides access.
 */
@Controller('search')
export class SearchController {
  constructor(
    private readonly index: ChapterTextSearch,
    private readonly chapters: ChaptersPublicApi,
    private readonly reindex: ReindexService,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  /** searchChapters: every word of `q` in the name or text (SRC-001..008), readable chapters only, sorted by name. */
  @Get('chapters')
  // The guard's access conditions (published, grant, owner) are applied by ChaptersPublicApi.readableQuickChapters.
  @Operation('searchChapters', { filter: true })
  async searchChapters(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<QuickChapterView[]> {
    const parsed = searchQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? 'q'), code: i.code.toUpperCase() })),
      });
    }
    const ids = await this.index.matchChapterIds(parsed.data.q);
    return this.chapters.readableQuickChapters(filter, principal, ids);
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
