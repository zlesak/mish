import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  CurrentPrincipal,
  decide,
  IDEMPOTENCY_KEY,
  KIT_AUDIT,
  KIT_MATRIX,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type AuditLog,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import {
  answerSaveSchema,
  attemptLocation,
  attemptStartSchema,
  myAttemptsQuerySchema,
  attemptSubmitSchema,
  overviewQuerySchema,
  resultLocation,
  stateQuerySchema,
  type AnswerSave,
  type AttemptDocument,
  type AttemptSubmit,
  type ResultDocument,
} from './attempt';
import { AttemptsService, cryptoRng } from './attempts.service';
import {
  AttemptLoader,
  QuizResultsLoader,
  QuizTakeLoader,
  QuizTrialLoader,
  ResultDetailLoader,
  ResultLoader,
} from './loaders';
import { scoreTrial, startTrial, trialScoreSchema, trialStartSchema, type TrialScore } from './trial';
import type { QuizForAttempt } from './ports';
import { ResultScope } from './result-scope';
import { resultStudentsQuerySchema, ResultStudentsService } from './result-students';
import { resultListQuerySchema, ResultsService } from './results.service';
import { TextPlaces } from './text-places';

/** Query parameters: 400 REQUEST_INVALID naming the parameter (after authorization, like the body). */
function parseQuery<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ProblemException({
    code: 'REQUEST_INVALID',
    errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
  });
}

const attemptOf = (r: ResourceFacts) => r.entity as AttemptDocument;

/**
 * docs/api/assessment.yaml, tag trials: the quiz tried by a teacher or an admin. Nothing is written, so nothing is
 * audited. The path is under /attempts, whose rate limit at the gateway it shares.
 */
@Controller('attempts/trials')
export class TrialsController {
  constructor(
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    private readonly places: TextPlaces,
  ) {}

  @Post()
  @HttpCode(200)
  @Operation('startQuizTrial', { load: QuizTrialLoader })
  start(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(trialStartSchema)) _body: { quizId: string },
    @CurrentPrincipal() principal: Principal,
  ) {
    return unwrap(startTrial(resource.entity as QuizForAttempt, cryptoRng, this.readsKey(principal, resource)));
  }

  @Post('score')
  @HttpCode(200)
  @Operation('scoreQuizTrial', { load: QuizTrialLoader })
  score(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(trialScoreSchema)) body: TrialScore,
    @CurrentPrincipal() principal: Principal,
  ) {
    const quiz = resource.entity as QuizForAttempt;
    return this.places.add(quiz.quizId, unwrap(scoreTrial(quiz, body, this.readsKey(principal, resource))), principal);
  }

  private readsKey(principal: Principal, resource: ResourceFacts): boolean {
    return decide(this.matrix, ['quiz.read-answer-key'], principal, resource).ok;
  }
}

/** docs/api/assessment.yaml, tag attempts. Every route is a matrix operation (quiz.take, attempt.*). */
@Controller('attempts')
export class AttemptsController {
  constructor(
    private readonly attempts: AttemptsService,
    private readonly results: ResultsService,
    private readonly places: TextPlaces,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  @Post()
  @Operation('startQuizAttempt', { load: QuizTakeLoader, audit: { action: 'start', entity: 'attempt' } })
  async start(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(attemptStartSchema)) _body: { quizId: string },
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { attempt, created } = unwrap(await this.attempts.start(resource.entity as QuizForAttempt, principal));
    if (created) {
      res.status(201).setHeader('Location', attemptLocation(attempt._id));
      this.audit.record({ action: 'start', outcome: 'success', entity: { type: 'attempt', id: attempt._id } });
    } else {
      res.status(200);
    }
    return this.attempts.view(attempt);
  }

  @Get()
  @Operation('getQuizAttemptState', { filter: true })
  state(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.attempts.state(parseQuery(stateQuerySchema, raw).quizId, filter, principal);
  }

  /** Before `:attemptId` (ASM-065): `mine` is a fixed path, never an attempt id. */
  @Get('mine')
  @Operation('listMyAttempts', { filter: true })
  mine(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.attempts.listMine(filter, principal, parseQuery(myAttemptsQuerySchema, raw).size);
  }

  @Get(':attemptId')
  @Operation('getQuizAttempt', { load: AttemptLoader })
  get(@LoadedResource() resource: ResourceFacts) {
    return this.attempts.view(attemptOf(resource));
  }

  @Put(':attemptId/answers/:questionId')
  @Operation('saveAttemptAnswer', { load: AttemptLoader })
  async save(
    @LoadedResource() resource: ResourceFacts,
    @Param('questionId') questionId: string,
    @Body(new ZodBody(answerSaveSchema)) body: AnswerSave,
  ) {
    return this.attempts.savedView(unwrap(await this.attempts.save(attemptOf(resource), questionId, body)));
  }

  /**
   * Idempotency (AS-04, main 30. 11.): `Idempotency-Key` is required and checked like the kit does, but the natural key
   * is the attempt: a repeated submission – with the same key or another – finds the attempt closed and gets its result
   * (200, ASM-020). Nothing is stored under the key, so a replay is a fresh resultView (R47 at display time) and the
   * answer key never lands in the idempotency store.
   */
  @Post(':attemptId/submit')
  @Operation('submitQuizAttempt', { load: AttemptLoader, audit: { action: 'submit', entity: 'attempt' } })
  async submit(
    @LoadedResource() resource: ResourceFacts,
    @Headers('idempotency-key') key: string | undefined,
    @Body(new ZodBody(attemptSubmitSchema)) body: AttemptSubmit,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (key === undefined || key === '') {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: [{ pointer: '', code: 'IDEMPOTENCY_KEY_REQUIRED', params: { header: 'Idempotency-Key' } }],
      });
    }
    if (!IDEMPOTENCY_KEY.test(key)) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: [{ pointer: '', code: 'IDEMPOTENCY_KEY_INVALID', params: { header: 'Idempotency-Key' } }],
      });
    }
    const attempt = attemptOf(resource);
    const { result, created, notCounted } = unwrap(await this.attempts.submit(attempt, body));
    // 201 only for a result this submission made; an attempt that was closed already – or that this very request
    // found past the tolerance and closed from its saved answers – answers 200 with `completion: expired` (ASM-018).
    if (created && result.completion === 'submitted') {
      res.status(201).setHeader('Location', resultLocation(result._id));
      this.audit.record({ action: 'submit', outcome: 'success', entity: { type: 'attempt', id: attempt._id } });
    } else {
      res.status(200);
    }
    const view = await this.places.add(attempt.quizId, await this.results.submitted(result, principal), principal);
    return { ...view, ...(notCounted && { notCounted }) };
  }
}

/** docs/api/assessment.yaml, tag results (result.*). Static paths before `{resultId}`. */
@Controller('results')
export class ResultsController {
  constructor(
    private readonly results: ResultsService,
    private readonly scope: ResultScope,
    private readonly students: ResultStudentsService,
    private readonly places: TextPlaces,
  ) {}

  /** The attempts of listQuizResults grouped by student (#1000): the same permission and filter. */
  @Get('students')
  @Operation('listQuizResultStudents', { filter: true })
  async byStudent(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ) {
    const query = parseQuery(resultStudentsQuerySchema, raw);
    const students = await this.scope.studentsOf(query, principal, 'listQuizResultStudents');
    return this.students.list(query, filter, principal, students);
  }

  /** The guard has applied the results permission (step 1); the group / course filter is decided here (PV-5, R87). */
  @Get()
  @Operation('listQuizResults', { filter: true })
  async list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ) {
    const query = parseQuery(resultListQuerySchema, raw);
    const students = await this.scope.studentsOf(query, principal, 'listQuizResults');
    return this.results.list(query, filter, principal, students);
  }

  @Get('overview')
  @Operation('getQuizResultsOverview', { load: QuizResultsLoader })
  async overview(@Query() raw: Record<string, unknown>, @CurrentPrincipal() principal: Principal) {
    const query = parseQuery(overviewQuerySchema, raw);
    const students = await this.scope.studentsOf(query, principal, 'getQuizResultsOverview');
    return this.results.overview(query.quizId, students);
  }

  @Get(':resultId')
  @Operation('getQuizResult', { load: ResultDetailLoader })
  async get(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal) {
    const doc = resource.entity as ResultDocument;
    return this.places.add(doc.quizId, await this.results.detail(doc, resource, principal, true), principal);
  }

  @Get(':resultId/summary')
  @Operation('getQuizResultSummary', { load: ResultLoader })
  summary(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal) {
    return this.results.detail(resource.entity as ResultDocument, resource, principal, false);
  }
}
