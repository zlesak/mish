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
  Res,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  CurrentPrincipal,
  KIT_MATRIX,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { readableQuizFilter } from './access';
import {
  deleteQuerySchema,
  listQuerySchema,
  ownerChangeSchema,
  quizInputSchema,
  quizLocation,
  quizUpdateSchema,
  toQuickView,
  toQuizView,
  toWithAnswersView,
  versionInputSchema,
  type QuickQuizView,
  type QuizDocument,
  type QuizInputShape,
  type QuizUpdateShape,
} from './quiz';
import { IssuesListing } from './issues-listing';
import { QuizLoader } from './quiz.loader';
import { QuizzesService } from './quizzes.service';
import { OwnerNamesInterceptor } from '../users';

/** Query parameters: 400 REQUEST_INVALID naming the parameter (shape after authorization, like the body). */
function parseQuery<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ProblemException({
    code: 'REQUEST_INVALID',
    errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
  });
}

const quizOf = (resource: ResourceFacts) => resource.entity as QuizDocument;

/**
 * docs/api/quiz.yaml. Every route is a matrix operation; the loader feeds the conditions (owner, published, draft,
 * chapter-access). Which view carries the key is decided here, per operation (S1): only createQuiz, updateQuiz and
 * getQuizWithAnswers (owner teacher and admin, AUTH-013) use `toWithAnswersView`.
 */
@UseInterceptors(OwnerNamesInterceptor)
@Controller('quizzes')
export class QuizzesController {
  constructor(
    private readonly quizzes: QuizzesService,
    private readonly issuesListing: IssuesListing,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  @Get()
  @Operation('listQuizzes', { filter: true })
  list(
    @Query() raw: Record<string, unknown>,
    // The kit binds a filter route to its @ListFilter. The guard's filter covers every action of listQuizzes, so it
    // includes quiz.list-issues; neither list below uses it.
    @ListFilter() _filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: QuickQuizView[] }> {
    const query = parseQuery(listQuerySchema, raw);
    // QZ-047: `hasIssues=true` is the list of quizzes to repair, decided by quiz.list-issues alone.
    if (query.hasIssues === true) return this.issuesListing.list(query, principal);
    const access = readableQuizFilter(this.matrix, principal);
    return this.quizzes.list(query, access, principal, this.issuesListing.countFor(principal));
  }

  @Post()
  @Operation('createQuiz', { idempotency: 'optional', audit: { action: 'create', entity: 'quiz' } })
  async create(
    @Body(new ZodBody(quizInputSchema)) body: QuizInputShape,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ) {
    const quiz = unwrap(await this.quizzes.create(body, principal));
    res.setHeader('Location', quizLocation(quiz._id));
    // The editor needs the server-assigned ids (QZ-037): the response is QuizWithAnswers, for the author only.
    return toWithAnswersView(quiz, await this.quizzes.issues(quiz));
  }

  @Get(':quizId')
  @Operation('getQuiz', { load: QuizLoader })
  async get(@LoadedResource() resource: ResourceFacts) {
    const quiz = quizOf(resource);
    return toQuizView(quiz, await this.quizzes.issues(quiz));
  }

  @Get(':quizId/summary')
  @Operation('getQuizSummary', { load: QuizLoader })
  summary(@LoadedResource() resource: ResourceFacts): QuickQuizView {
    return toQuickView(quizOf(resource));
  }

  @Get(':quizId/with-answers')
  @Operation('getQuizWithAnswers', { load: QuizLoader })
  async withAnswers(@LoadedResource() resource: ResourceFacts) {
    const quiz = quizOf(resource);
    return toWithAnswersView(quiz, await this.quizzes.issues(quiz));
  }

  @Put(':quizId')
  @Operation('updateQuiz', { load: QuizLoader, audit: { action: 'update', entity: 'quiz' } })
  async update(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(quizUpdateSchema)) body: QuizUpdateShape,
    @CurrentPrincipal() principal: Principal,
  ) {
    const quiz = unwrap(await this.quizzes.update(quizOf(resource), body, principal));
    return toWithAnswersView(quiz, await this.quizzes.issues(quiz));
  }

  @Delete(':quizId')
  @HttpCode(204)
  @Operation('deleteQuiz', { load: QuizLoader, audit: { action: 'delete', entity: 'quiz' } })
  async delete(@LoadedResource() resource: ResourceFacts, @Query() raw: Record<string, unknown>): Promise<void> {
    const { version } = parseQuery(deleteQuerySchema, raw);
    unwrap(await this.quizzes.delete(quizOf(resource), version));
  }

  @Post(':quizId/publish')
  @HttpCode(200)
  @Operation('publishQuiz', { load: QuizLoader, audit: { action: 'publish', entity: 'quiz' } })
  async publish(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(versionInputSchema)) body: { version: number },
  ): Promise<QuickQuizView> {
    return toQuickView(unwrap(await this.quizzes.publish(quizOf(resource), body.version)));
  }

  @Post(':quizId/unpublish')
  @HttpCode(200)
  @Operation('unpublishQuiz', { load: QuizLoader, audit: { action: 'unpublish', entity: 'quiz' } })
  async unpublish(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(versionInputSchema)) body: { version: number },
  ): Promise<QuickQuizView> {
    return toQuickView(unwrap(await this.quizzes.unpublish(quizOf(resource), body.version)));
  }

  @Put(':quizId/owner')
  @Operation('changeQuizOwner', { load: QuizLoader, audit: { action: 'owner-changed', entity: 'quiz' } })
  async changeOwner(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(ownerChangeSchema)) body: { ownerId: string; version: number },
  ): Promise<QuickQuizView> {
    return toQuickView(unwrap(await this.quizzes.changeOwner(quizOf(resource), body)));
  }
}
