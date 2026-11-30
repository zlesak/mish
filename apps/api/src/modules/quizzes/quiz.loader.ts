import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type Principal, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { ChaptersPublicApi } from '../chapters';
import { hasChapterAccess, quizFacts } from './access';
import { idSchema } from './quiz';
import { QuizzesService } from './quizzes.service';

/**
 * checkOrder step "load" for /quizzes/{quizId}/**: the quiz and the facts the matrix needs (owner, published, draft,
 * chapter-access). A student asking for a draft or a quiz of an unreadable chapter is denied as 404 by the matrix
 * (`quiz.read-others` denyAs 404, D7), the same answer as for a quiz that does not exist.
 */
@Injectable()
export class QuizLoader implements ResourceLoader {
  constructor(
    private readonly quizzes: QuizzesService,
    private readonly chapters: ChaptersPublicApi,
  ) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['quizId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'quizId', code: 'PATTERN' }] });
    }
    const doc = await this.quizzes.get(id.data);
    return doc === null ? undefined : quizFacts(doc, await hasChapterAccess(doc, principal, this.chapters));
  }
}
