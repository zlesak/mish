import { Body, Controller, Delete, Get, HttpCode, Param, Put } from '@nestjs/common';
import {
  CurrentPrincipal,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { idSchema, type QuizDocument } from './quiz';
import { QuizLoader } from './quiz.loader';
import { timeExceptionInputSchema, type TimeExceptionInput } from './time-exceptions';
import { TimeExceptionsService } from './time-exceptions.service';

const quizOf = (resource: ResourceFacts) => resource.entity as QuizDocument;

/** docs/api/quiz.yaml: more time at a quiz (QZ-095). Every route is for whoever may edit the quiz. */
@Controller('quizzes/:quizId/time-exceptions')
export class TimeExceptionsController {
  constructor(private readonly exceptions: TimeExceptionsService) {}

  @Get()
  @Operation('listQuizTimeExceptions', { load: QuizLoader })
  list(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal) {
    return this.exceptions.list(quizOf(resource)._id, principal);
  }

  @Put()
  @Operation('setQuizTimeException', { load: QuizLoader, audit: { action: 'time-exception-set', entity: 'quiz' } })
  async set(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(timeExceptionInputSchema)) body: TimeExceptionInput,
    @CurrentPrincipal() principal: Principal,
  ) {
    unwrap(await this.exceptions.set(quizOf(resource), body, principal));
    return this.exceptions.list(quizOf(resource)._id, principal);
  }

  @Delete(':exceptionId')
  @HttpCode(204)
  @Operation('deleteQuizTimeException', {
    load: QuizLoader,
    audit: { action: 'time-exception-removed', entity: 'quiz' },
  })
  async delete(@LoadedResource() resource: ResourceFacts, @Param('exceptionId') exceptionId: string): Promise<void> {
    const id = idSchema.safeParse(exceptionId);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'exceptionId', code: 'PATTERN' }] });
    }
    unwrap(await this.exceptions.remove(quizOf(resource)._id, id.data));
  }
}
