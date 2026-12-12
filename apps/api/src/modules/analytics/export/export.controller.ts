import { Body, Controller, Get, HttpCode, Inject, Injectable, Post, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ObjectId, type MongoClient } from 'mongodb';
import {
  CurrentPrincipal,
  KIT_CONFIG,
  KIT_MONGO,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type AppConfig,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import { OperationsService, operationLocation, type OperationView } from '../../operations';
import { learningExportInputSchema, validateExportInput, type LearningExportInput } from './export-input';
import { exportFiles, exportsBucket, isObjectIdHex } from './export-store';
import { EXPORT_KIND, LearningExportService, type LearningExportResult } from './export.service';

const OPERATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
type ExportOperation = NonNullable<Awaited<ReturnType<OperationsService['get']>>>;

/**
 * checkOrder step "load" of downloadLearningExport: the operation as the `initiator` fact (the matrix allows only the
 * admin who started it; another admin 403 NOT_PERMITTED – he sees the operation through operation.read-others, so 404
 * would hide nothing, ADR 0008 R80, AN-063). An id that is not an `analytics-export` operation does not exist here (404).
 */
@Injectable()
export class LearningExportLoader implements ResourceLoader {
  constructor(private readonly operations: OperationsService) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const raw = request.params['operationId'];
    if (typeof raw !== 'string' || !OPERATION_ID.test(raw))
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'operationId', code: 'PATTERN' }] });
    const op = await this.operations.get(raw);
    if (op === null || op.kind !== EXPORT_KIND) return undefined;
    return { entity: op, initiatorId: op.initiatorId, audit: { type: 'learning-export', id: op._id } };
  }
}

/** docs/api/analytics.yaml: startLearningExport and downloadLearningExport (AN-9, ADR 0008 R80). No UI (v1). */
@Controller('analytics/exports')
export class LearningExportController {
  constructor(
    private readonly exports: LearningExportService,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post()
  @HttpCode(202)
  @Operation('startLearningExport', {
    idempotency: 'optional',
    audit: { action: 'analytics.export', entity: 'learning-export' },
  })
  async start(
    @Body(new ZodBody(learningExportInputSchema)) body: LearningExportInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationView> {
    const scope = unwrap(validateExportInput(body));
    const view = await this.exports.start(principal.sub, scope);
    res.setHeader('Location', operationLocation(view.id));
    res.setHeader('Retry-After', String(this.config.OPERATION_POLL_S));
    return view;
  }

  /**
   * The file, only while it exists: after `succeeded` and before `expiresAt` (24 h). Before, after, or when the cleanup
   * already took it: 404. A successful download is not audited (AUD-009), a denied one is (guard).
   */
  @Get(':operationId/file')
  @Operation('downloadLearningExport', {
    load: LearningExportLoader,
    audit: { action: 'download', entity: 'learning-export' },
  })
  async download(@LoadedResource() resource: ResourceFacts, @Res() res: Response): Promise<void> {
    const op = resource.entity as ExportOperation;
    const result = op.result as LearningExportResult | undefined;
    const fileId = op.resource?.id;
    if (
      op.state !== 'succeeded' ||
      result === undefined ||
      fileId === undefined ||
      !isObjectIdHex(fileId) ||
      Date.now() >= Date.parse(result.expiresAt)
    )
      throw new ProblemException({ code: 'NOT_FOUND' });
    const id = new ObjectId(fileId);
    const file = await exportFiles(this.mongo.db()).findOne({ _id: id });
    if (file === null) throw new ProblemException({ code: 'NOT_FOUND' });
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Length', String(file.length));
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = exportsBucket(this.mongo.db()).openDownloadStream(id);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}
