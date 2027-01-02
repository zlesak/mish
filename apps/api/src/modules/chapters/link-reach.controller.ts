import { Controller, Get, Query } from '@nestjs/common';
import { CurrentPrincipal, Operation, ProblemException, type Principal } from '@mish/service-kit';
import { ChapterLinkReach, linkReachQuerySchema } from './link-reach';

/** docs/api/chapter.yaml, getChapterLinkReach (CH-070). */
@Controller('chapters/link-reach')
export class LinkReachController {
  constructor(private readonly reach: ChapterLinkReach) {}

  @Get()
  @Operation('getChapterLinkReach')
  async get(
    @Query() raw: Record<string, unknown>,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ restrictedChapterIds: string[] }> {
    const parsed = linkReachQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
      });
    }
    return { restrictedChapterIds: await this.reach.restricted(parsed.data, principal) };
  }
}
