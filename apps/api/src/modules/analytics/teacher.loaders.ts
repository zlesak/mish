import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type Principal, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { TeacherAnalyticsSources } from './teacher-sources';

// checkOrder step "load" (AUTH-021) of the three teacher aggregates: the owner of the object named in the path, as the
// fact the matrix turns into `owner` / `quiz-owner`. An object that does not exist is 404; one that exists but is not the
// teacher's is the matrix's 403 (R77: "like today" for content the teacher can see, ADR 0008).

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function idOf(request: Request, parameter: string): string {
  const raw = request.params[parameter];
  if (typeof raw !== 'string' || !ID.test(raw))
    throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter, code: 'PATTERN' }] });
  return raw;
}

/** getChapterReach: the chapter's owner; the entity handed on is the outline (the subchapters to report on). */
@Injectable()
export class ChapterReachLoader implements ResourceLoader {
  constructor(private readonly sources: TeacherAnalyticsSources) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const chapterId = idOf(request, 'chapterId');
    const chapter = await this.sources.chapter(chapterId);
    if (chapter === null) return undefined;
    return { entity: chapter.subchapters, ownerId: chapter.ownerId, audit: { type: 'chapter', id: chapterId } };
  }
}

/** getModelProblemAreas: the model's owner, also the entity (whose quizzes count). */
@Injectable()
export class ModelProblemAreasLoader implements ResourceLoader {
  constructor(private readonly sources: TeacherAnalyticsSources) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const modelId = idOf(request, 'modelId');
    const model = await this.sources.modelOwner(modelId);
    if (model === null) return undefined;
    return { entity: model.ownerId, ownerId: model.ownerId, audit: { type: 'model', id: modelId } };
  }
}

/** getQuizStudyImpact: `quiz-owner`, the current owner of the quiz, after its deletion the last one (as the overview). */
@Injectable()
export class QuizStudyImpactLoader implements ResourceLoader {
  constructor(private readonly sources: TeacherAnalyticsSources) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const quizId = idOf(request, 'quizId');
    const quiz = await this.sources.quizOwnership(quizId);
    if (quiz === null) return undefined;
    return {
      entity: quizId,
      conditions: { 'quiz-owner': quiz.ownerId !== null && quiz.ownerId === principal.sub },
      audit: { type: 'quiz', id: quizId },
    };
  }
}
