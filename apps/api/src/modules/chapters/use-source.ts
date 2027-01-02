import { Injectable } from '@nestjs/common';
import { countByState, type ContentCount } from '../../shared/content-count';
import { ChaptersService } from './chapters.service';

/** #1061 (analytics, the administrator's summary of use): counts only. A port of its own. */
export abstract class ChapterUseSource {
  abstract count(): Promise<ContentCount>;
}

@Injectable()
export class ChapterUseSourceImpl extends ChapterUseSource {
  constructor(private readonly chapters: ChaptersService) {
    super();
  }

  override count(): Promise<ContentCount> {
    return countByState(this.chapters.collection);
  }
}
