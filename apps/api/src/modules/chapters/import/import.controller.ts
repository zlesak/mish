import { Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CurrentPrincipal,
  IDEMPOTENT_REPLAY_HEADER,
  KIT_CONFIG,
  Operation,
  unwrap,
  type AppConfig,
  type Principal,
} from '@mish/service-kit';
import { operationLocation, type OperationView } from '../../operations';
import { RequireFlag } from '../../flags';
import { ImportGateLoader } from './import-gate.loader';
import { MoodleImportService } from './import.service';

/** chapter.yaml importChapterFromMoodle: `202` with the operation `chapter-import-moodle` (new or existing chapter). */
@Controller('chapters/imports')
export class MoodleImportController {
  constructor(
    private readonly imports: MoodleImportService,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('moodle')
  @HttpCode(202)
  @RequireFlag('chapters.moodle-import')
  // The target is in the streamed body: the guard gates the roles only, the service decides the action (PV-12).
  @Operation('importChapterFromMoodle', { load: ImportGateLoader, audit: { action: 'import', entity: 'chapter' } })
  async importFromMoodle(
    @Req() req: Request,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationView> {
    const key = req.headers['idempotency-key'];
    const result = await this.imports.receive(req, principal, typeof key === 'string' ? key : undefined);
    if (!result.ok) {
      // The rest of a refused body is not read: close the connection instead of keeping it alive.
      res.setHeader('Connection', 'close');
      return unwrap(result);
    }
    if (result.value.replay) res.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
    const view = result.value.operation;
    res.setHeader('Location', operationLocation(view.id));
    if (view.state === 'queued' || view.state === 'running')
      res.setHeader('Retry-After', String(this.config.OPERATION_POLL_S));
    return view;
  }
}
