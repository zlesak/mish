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
import { chapterFacts, hasGroupGrant } from '../access';
import { idSchema } from '../chapter';
import { ChaptersService } from '../chapters.service';
import { GroupDirectory } from '../ports';

/**
 * checkOrder step "load" for /chapters/{chapterId}/reading-progress: the chapter and its facts, plus the two conditions of
 * the reading-progress actions. `chapter-readable` is *the matrix's own answer for getChapter* (the actions of that
 * operation decided over the same facts), not a second copy of the rules: when access changes (groups, V11-7) it follows.
 */
@Injectable()
export class ReadingLoader implements ResourceLoader {
  constructor(
    private readonly chapters: ChaptersService,
    private readonly groups: GroupDirectory,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['chapterId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'chapterId', code: 'PATTERN' }] });
    }
    const doc = await this.chapters.get(id.data);
    if (doc === null) return undefined;
    // Group grants (CRS-016): the caller's groups are read now, and only when the chapter has a group grant.
    const groupIds = hasGroupGrant(doc) ? await this.groups.groupIdsOf(principal.sub) : [];
    const facts = chapterFacts(doc, principal, groupIds, new Date());
    const actions = this.matrix.operations.get('getChapter');
    if (actions === undefined) throw new Error('operation getChapter is not in the permission matrix');
    const readable = decide(this.matrix, actions, principal, facts).ok;
    return {
      ...facts,
      conditions: { ...facts.conditions, 'chapter-readable': readable, 'not-chapter-readable': !readable },
    };
  }
}
