import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type Principal, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { chapterFacts } from './access';
import { idSchema } from './chapter';
import { ChaptersService } from './chapters.service';

/**
 * checkOrder step "load" for /chapters/{chapterId}/**: the chapter and the facts the matrix needs (owner, published,
 * draft, access-grant, chapter-owner). A student asking for a draft or an ungranted chapter is then denied as 404 by
 * the matrix (`chapter.read-others` denyAs 404, D7), the same answer as for a chapter that does not exist.
 */
@Injectable()
export class ChapterLoader implements ResourceLoader {
  constructor(private readonly chapters: ChaptersService) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['chapterId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'chapterId', code: 'PATTERN' }] });
    }
    const doc = await this.chapters.get(id.data);
    return doc === null ? undefined : chapterFacts(doc, principal, new Date());
  }
}
