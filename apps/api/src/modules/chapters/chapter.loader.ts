import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException, type Principal, type ResourceFacts, type ResourceLoader } from '@mish/service-kit';
import { chapterFacts, hasGroupGrant } from './access';
import { idSchema } from './chapter';
import { ChaptersService } from './chapters.service';
import { GroupDirectory } from './ports';

/**
 * checkOrder step "load" for /chapters/{chapterId}/**: the chapter and the facts the matrix needs (owner, published,
 * draft, access-grant, chapter-owner). A student asking for a draft or an ungranted chapter is then denied as 404 by
 * the matrix (`chapter.read-others` denyAs 404, D7), the same answer as for a chapter that does not exist.
 *
 * Group grants (CRS-016): the caller's groups are read from `courses` on this request, and only when the chapter has a
 * group grant (otherwise `access-grant` cannot depend on them and getChapter pays no extra query).
 */
@Injectable()
export class ChapterLoader implements ResourceLoader {
  constructor(
    private readonly chapters: ChaptersService,
    private readonly groups: GroupDirectory,
  ) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['chapterId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'chapterId', code: 'PATTERN' }] });
    }
    const doc = await this.chapters.get(id.data);
    if (doc === null) return undefined;
    const groupIds = hasGroupGrant(doc) ? await this.groups.groupIdsOf(principal.sub) : [];
    return chapterFacts(doc, principal, groupIds, new Date());
  }
}
