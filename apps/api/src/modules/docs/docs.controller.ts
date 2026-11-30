import { readFile } from 'node:fs/promises';
import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  CurrentPrincipal,
  ListFilter,
  LoadedResource,
  Operation,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { GuideLoader, ImageLoader } from './docs.loader';
import { DocsStore, mayRead, type DocsEntry, type DocsGuide } from './docs.store';

/** docs/api/docs.yaml: role guides (M2-14a). Public guides are static files of the shell and never come here. */
@Controller('docs')
export class DocsController {
  constructor(@Inject(DocsStore) private readonly store: DocsStore) {}

  /** listDocsGuides: the entries whose roles the caller has (a filter, not a 403; DOC-003). */
  @Get('guides')
  @Operation('listDocsGuides', { filter: true })
  list(
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): DocsEntry[] {
    res.setHeader('Cache-Control', 'private, no-cache');
    const holds = (condition: string, entry: DocsEntry) =>
      condition === 'entry-role' ? mayRead(entry.roles, principal) : false;
    return this.store.entries.filter(
      (entry) => filter.unrestricted || filter.anyOf.some((cell) => cell.when.every((c) => holds(c, entry))),
    );
  }

  @Get('guides/:guideId')
  @Operation('getDocsGuide', { load: GuideLoader })
  get(@LoadedResource() resource: ResourceFacts, @Res({ passthrough: true }) res: Response): DocsGuide {
    res.setHeader('Cache-Control', 'private, no-cache');
    return resource.entity as DocsGuide;
  }

  @Get('images/:fileName')
  @Operation('getDocsImage', { load: ImageLoader })
  async image(@LoadedResource() resource: ResourceFacts, @Res() res: Response): Promise<void> {
    const { file } = resource.entity as { file: string };
    const body = await readFile(file);
    res.status(200);
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Revalidated every time (ETag → 304): a role image must not stay usable from the browser cache after sign-out.
    res.setHeader('Cache-Control', 'private, no-cache');
    res.send(body);
  }
}
