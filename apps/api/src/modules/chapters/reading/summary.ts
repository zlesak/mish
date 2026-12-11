import { Injectable } from '@nestjs/common';
import type { Principal } from '@mish/service-kit';
import { ReadingService } from './reading.service';

/**
 * AN-6 ("Moje studium", ADR 0008 R76): the counts of the caller's chapters in progress and completed, read from the
 * reading progress that this module owns. `analytics` only composes them into the summary (the owner of the data reads
 * it, R56 addendum: analytics never reads `chapter_reading` itself). Only the caller's own progress and only chapters
 * the caller may read now. A port of its own, not a method of `ChaptersPublicApi`, so the fakes of that API in other
 * modules' tests stay as they are (like `ChapterOutlineSource`).
 */
export abstract class ReadingSummarySource {
  abstract readingCounts(principal: Principal): Promise<{ readonly inProgress: number; readonly completed: number }>;
}

@Injectable()
export class ReadingSummarySourceImpl extends ReadingSummarySource {
  constructor(private readonly reading: ReadingService) {
    super();
  }

  override readingCounts(principal: Principal) {
    return this.reading.counts(principal);
  }
}
