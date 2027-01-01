import { Body, Controller, Get, Put, Query, UseInterceptors } from '@nestjs/common';
import {
  CurrentPrincipal,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import type { ChapterDocument } from '../chapter';
import { ReadingLoader } from './reading.loader';
import { ReadingService } from './reading.service';
import {
  readingListQuerySchema,
  readingUpdateSchema,
  type ReadingChapterView,
  type ReadingProgressView,
  type ReadingUpdate,
} from './reading';
import { OwnerNamesInterceptor } from '../../users';

/** The only condition of the list's pending filter this module can apply (the rest of the access is `listChapters`'). */
const LIST_CONDITION = 'chapter-readable';

/**
 * docs/api/chapter.yaml tag `reading` (#88, R56). The own-progress routes only: no route takes a user id (CH-032).
 * Registered before ChaptersController, whose `GET /chapters/:chapterId` would otherwise take `reading-progress` as an id.
 */
@UseInterceptors(OwnerNamesInterceptor)
@Controller('chapters')
export class ReadingController {
  constructor(private readonly reading: ReadingService) {}

  @Get('reading-progress')
  @Operation('listChapterReadingProgress', { filter: true })
  list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: ReadingChapterView[] }> {
    // Fail closed: the matrix cell of this operation is `chapter-readable` for every role and nothing else; any other
    // pending condition (or an unconditional allow) means the matrix changed and this code did not follow.
    if (filter.unrestricted || filter.anyOf.some(({ when }) => when.length !== 1 || when[0] !== LIST_CONDITION)) {
      throw new Error(`listChapterReadingProgress applies only ${LIST_CONDITION}`);
    }
    const parsed = readingListQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
      });
    }
    return this.reading.list(parsed.data, principal);
  }

  @Get(':chapterId/reading-progress')
  @Operation('getChapterReadingProgress', { load: ReadingLoader })
  get(
    @LoadedResource() resource: ResourceFacts,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ReadingProgressView> {
    return this.reading.get(resource.entity as ChapterDocument, principal);
  }

  @Put(':chapterId/reading-progress')
  @Operation('updateChapterReadingProgress', { load: ReadingLoader })
  async put(
    @LoadedResource() resource: ResourceFacts,
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodBody(readingUpdateSchema)) body: ReadingUpdate,
  ): Promise<ReadingProgressView> {
    return unwrap(await this.reading.put(resource.entity as ChapterDocument, principal, body));
  }
}
