import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  CurrentPrincipal,
  IDEMPOTENT_REPLAY_HEADER,
  KIT_CONFIG,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type AppConfig,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { operationLocation, type OperationView } from '../operations';
import {
  idSchema,
  impactInputSchema,
  listQuerySchema,
  modelInputSchema,
  modelUpdateSchema,
  ownerChangeSchema,
  toModelView,
  toQuickModelView,
  versionInputSchema,
  type ImpactInput,
  type ModelDocument,
  type ModelInput,
  type ModelUpdate,
} from './model';
import { ModelFileAccess } from './model-file-access';
import { ModelImpactPreview } from './model-impact-preview';
import { ModelLoader } from './model.loader';
import { ModelsService } from './models.service';
import { PicturesService } from './pictures/pictures.service';
import { UploadsService } from './uploads.service';
import { OwnerNamesInterceptor } from '../users';

const invalid = (issues: readonly z.core.$ZodIssue[]) =>
  new ProblemException({
    code: 'REQUEST_INVALID',
    errors: issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
  });

export const idsSchema = z.array(idSchema).min(1).max(20);
export const deleteQuerySchema = z.object({ version: z.coerce.number().int().min(1) });

/** docs/api/model.yaml. Static paths (`uploads`, `pictures`, `batch`) are declared before `:modelId` (Nest matches in order). */
@UseInterceptors(OwnerNamesInterceptor)
@Controller('models')
export class ModelsController {
  constructor(
    private readonly models: ModelsService,
    private readonly uploads: UploadsService,
    private readonly pictures: PicturesService,
    private readonly files: ModelFileAccess,
    private readonly impactPreview: ModelImpactPreview,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
  ) {}

  private accepted(res: Response, view: OperationView): OperationView {
    res.setHeader('Location', operationLocation(view.id));
    if (view.state === 'queued' || view.state === 'running')
      res.setHeader('Retry-After', String(this.config.OPERATION_POLL_S));
    return view;
  }

  @Get()
  @Operation('listModels', { filter: true })
  async list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ) {
    const query = listQuerySchema.safeParse(raw);
    if (!query.success) throw invalid(query.error.issues);
    const page = await this.models.list(query.data, filter, principal);
    return {
      total: page.total,
      page: page.page,
      elements: page.elements.map((doc) => toQuickModelView(doc, principal)),
    };
  }

  @Post()
  @HttpCode(202)
  @Operation('createModel', { idempotency: 'required', audit: { action: 'create', entity: 'model' } })
  async create(
    @Body(new ZodBody(modelInputSchema)) body: ModelInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationView> {
    return this.accepted(res, unwrap(await this.models.create(body, principal)));
  }

  @Post('uploads')
  @HttpCode(202)
  @Operation('uploadModelFile', { audit: { action: 'upload', entity: 'model-upload' } })
  async upload(
    @Req() req: Request,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationView> {
    const key = req.headers['idempotency-key'];
    const result = await this.uploads.receive(req, principal.sub, typeof key === 'string' ? key : undefined);
    if (!result.ok) {
      // The rest of a refused body is not read: close the connection instead of keeping it alive.
      res.setHeader('Connection', 'close');
      return unwrap(result);
    }
    if (result.value.replay) res.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
    return this.accepted(res, result.value.operation);
  }

  @Post('pictures')
  @HttpCode(201)
  @Operation('uploadModelPicture', { audit: { action: 'upload', entity: 'model-picture' } })
  async uploadPicture(
    @Req() req: Request,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ pictureId: string }> {
    const result = await this.pictures.upload(req, principal.sub);
    // The rest of a refused body is not read: close the connection instead of keeping it alive.
    if (!result.ok) res.setHeader('Connection', 'close');
    return unwrap(result);
  }

  @Get('batch')
  @Operation('listModelsByIds', { filter: true })
  async batch(
    @Query('ids') raw: unknown,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ) {
    const ids = idsSchema.safeParse(typeof raw === 'string' ? [raw] : raw);
    if (!ids.success) throw invalid(ids.error.issues.map((i) => ({ ...i, path: ['ids'] })));
    return (await this.models.byIds(ids.data, filter)).map((doc) => toModelView(doc, principal));
  }

  @Get(':modelId')
  @Operation('getModel', { load: ModelLoader })
  get(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal) {
    return toModelView(resource.entity as ModelDocument, principal);
  }

  @Put(':modelId')
  @HttpCode(202)
  @Operation('updateModel', {
    load: ModelLoader,
    idempotency: 'required',
    audit: { action: 'update', entity: 'model' },
  })
  async update(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(modelUpdateSchema)) body: ModelUpdate,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationView> {
    return this.accepted(res, unwrap(await this.models.update(resource.entity as ModelDocument, body, principal)));
  }

  @Delete(':modelId')
  @HttpCode(204)
  @Operation('deleteModel', { load: ModelLoader, audit: { action: 'delete', entity: 'model' } })
  async delete(@LoadedResource() resource: ResourceFacts, @Query() raw: Record<string, unknown>): Promise<void> {
    const query = deleteQuerySchema.safeParse(raw);
    if (!query.success) throw invalid(query.error.issues);
    unwrap(await this.models.delete(resource.entity as ModelDocument, query.data.version));
  }

  @Get(':modelId/summary')
  @Operation('getModelSummary', { load: ModelLoader })
  summary(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal) {
    return toQuickModelView(resource.entity as ModelDocument, principal);
  }

  @Post(':modelId/publish')
  @HttpCode(200)
  @Operation('publishModel', { load: ModelLoader, audit: { action: 'publish', entity: 'model' } })
  async publish(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(versionInputSchema)) body: { version: number },
    @CurrentPrincipal() principal: Principal,
  ) {
    const doc = unwrap(await this.models.setState(resource.entity as ModelDocument, 'published', body.version));
    return toModelView(doc, principal);
  }

  @Post(':modelId/unpublish')
  @HttpCode(200)
  @Operation('unpublishModel', { load: ModelLoader, audit: { action: 'unpublish', entity: 'model' } })
  async unpublish(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(versionInputSchema)) body: { version: number },
    @CurrentPrincipal() principal: Principal,
  ) {
    const doc = unwrap(await this.models.setState(resource.entity as ModelDocument, 'draft', body.version));
    return toModelView(doc, principal);
  }

  @Put(':modelId/owner')
  @Operation('changeModelOwner', { load: ModelLoader, audit: { action: 'owner-changed', entity: 'model' } })
  async owner(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(ownerChangeSchema)) body: { ownerId: string; version: number },
    @CurrentPrincipal() principal: Principal,
  ) {
    const doc = unwrap(await this.models.changeOwner(resource.entity as ModelDocument, body.ownerId, body.version));
    return toModelView(doc, principal);
  }

  @Get(':modelId/usage')
  @Operation('getModelUsage', { load: ModelLoader })
  usage(@LoadedResource() resource: ResourceFacts) {
    const doc = resource.entity as ModelDocument;
    // Quizzes from the projection (QuizModelsChanged, ADR 0006 R43). Teachers see every quiz (R49 Q10 A), so none is
    // hidden in v1; the field stays for the shape (model.yaml ModelUsage).
    return { chapters: doc.usage.chapters, quizzes: doc.usage.quizzes ?? [], hiddenQuizzes: 0 };
  }

  /**
   * previewModelImpact (MOD-019, R63): the question numbers and chapters a file replacement would break; writes
   * nothing. Owner and admin only (model.preview-impact); the body is validated after the guard (#80).
   */
  @Post(':modelId/impact')
  @HttpCode(200)
  @Operation('previewModelImpact', { load: ModelLoader })
  async impact(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(impactInputSchema)) body: ImpactInput,
    @CurrentPrincipal() principal: Principal,
  ) {
    return unwrap(await this.impactPreview.preview(resource.entity as ModelDocument, body, principal));
  }

  /**
   * FILE-033: the model's current picture for whoever may read the model (the guard decided, D7 included). Any other id
   * is 404, like a missing one. A new picture has a new id, so the answer is cached like the model's files.
   */
  @Get(':modelId/pictures/:pictureId')
  @Operation('downloadModelPicture', { load: ModelLoader })
  async downloadPicture(
    @LoadedResource() resource: ResourceFacts,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.files.picture(resource, req.params['pictureId'], res);
  }

  /**
   * FILE-019 / T-B4-06: the file must belong to the tree of the model in the path, which the caller may read (the
   * guard checked the model, D7 included). A file outside the tree is 404, like a missing one, and audited as
   * download/denied (AUD-009). Content-addressed: ETag = SHA-256, immutable private caching (R16).
   *
   * FILE-028 (R64, S8): a file of an OLDER tree of this model (MOD-020) only for a teacher or an admin (who read the
   * model through model.read-*, unconditional for them) or a caller whose attempt or result snapshot names exactly this
   * file (`attempt-snapshot`, model.read-previous-tree). The guard lets a student through model.read-published for any
   * file of a published model, so the older-tree rule is decided here; anyone else gets the same 404 + audit.
   */
  @Get(':modelId/files/:fileId')
  @Operation('downloadModelFile', { load: ModelLoader })
  async download(
    @LoadedResource() resource: ResourceFacts,
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.files.file(resource, principal, req.params['fileId'], res);
  }
}
