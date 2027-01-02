import { Injectable } from '@nestjs/common';
import { countByState, type ContentCount } from '../../shared/content-count';
import { QuizzesService } from './quizzes.service';

/** #1061 (analytics, the administrator's summary of use): counts only. A port of its own. */
export abstract class QuizUseSource {
  abstract count(): Promise<ContentCount>;
}

@Injectable()
export class QuizUseSourceImpl extends QuizUseSource {
  constructor(private readonly quizzes: QuizzesService) {
    super();
  }

  override count(): Promise<ContentCount> {
    return countByState(this.quizzes.collection);
  }
}
