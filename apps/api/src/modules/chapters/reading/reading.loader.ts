import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import {
  decide,
  KIT_MATRIX,
  ProblemException,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import { chapterFacts } from '../access';
import { idSchema } from '../chapter';
import { ChaptersService } from '../chapters.service';

/**
 * checkOrder step "load" for /chapters/{chapterId}/reading-progress: the chapter and its facts, plus the two conditions of
 * the reading-progress actions. `chapter-readable` is *the matrix's own answer for getChapter* (the actions of that
 * operation decided over the same facts), not a second copy of the rules: when access changes (groups, V11-7) it follows.
 */
@Injectable()
export class ReadingLoader implements ResourceLoader {
  constructor(
    private readonly chapters: ChaptersService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['chapterId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'chapterId', code: 'PATTERN' }] });
    }
    const doc = await this.chapters.get(id.data);
    if (doc === null) return undefined;
    const facts = chapterFacts(doc, principal, new Date());
    const actions = this.matrix.operations.get('getChapter');
    if (actions === undefined) throw new Error('operation getChapter is not in the permission matrix');
    const readable = decide(this.matrix, actions, principal, facts).ok;
    return {
      ...facts,
      conditions: { ...facts.conditions, 'chapter-readable': readable, 'not-chapter-readable': !readable },
    };
  }
}
