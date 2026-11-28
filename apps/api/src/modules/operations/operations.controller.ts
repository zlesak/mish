import { Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CurrentPrincipal,
  KIT_CONFIG,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  type AppConfig,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { isTerminal, listQuerySchema, toView, type OperationDocument, type OperationView } from './operation';
import { OperationEvents } from './operation-events';
import { OperationsService } from './operations.service';
import { OperationLoader } from './operation.loader';

/** docs/api/operations.yaml: reading, following (SSE) and cancelling operations. Starting one is the owning module's job. */
@Controller('operations')
export class OperationsController {
  constructor(
    private readonly operations: OperationsService,
    private readonly events: OperationEvents,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @Operation('listOperations', { filter: true })
  async list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: OperationView[] }> {
    const query = listQuerySchema.safeParse(raw);
    if (!query.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: query.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
      });
    }
    return this.operations.list(query.data, filter, principal);
  }

  @Get(':operationId')
  @Operation('getOperation', { load: OperationLoader })
  get(@LoadedResource() resource: ResourceFacts, @Res({ passthrough: true }) res: Response): OperationView {
    const op = resource.entity as OperationDocument;
    // OPS-005: polling interval when SSE is not used; a finished operation has nothing more to wait for.
    if (!isTerminal(op.state)) res.setHeader('Retry-After', String(this.config.OPERATION_POLL_S));
    return toView(op);
  }

  @Get(':operationId/events')
  @Operation('streamOperationEvents', { load: OperationLoader })
  stream(
    @Req() req: Request,
    @Res() res: Response,
    @LoadedResource() resource: ResourceFacts,
    @CurrentPrincipal() principal: Principal,
  ): void {
    this.events.open(req, res, resource.entity as OperationDocument, principal);
  }

  @Post(':operationId/cancel')
  @HttpCode(202)
  @Operation('cancelOperation', { load: OperationLoader, audit: { action: 'cancel', entity: 'operation' } })
  async cancel(@LoadedResource() resource: ResourceFacts): Promise<OperationView> {
    const op = resource.entity as OperationDocument;
    return toView(unwrap(await this.operations.requestCancel(op._id)));
  }
}
