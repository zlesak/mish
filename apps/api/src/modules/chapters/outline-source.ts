import { Injectable } from '@nestjs/common';
import { buildOutline } from '@mish/content';
import { ChaptersService } from './chapters.service';

/** The owner and the current subchapters of a chapter, in the order of its outline. */
export interface ChapterOutlineView {
  readonly ownerId: string | null;
  readonly subchapters: readonly { readonly id: string; readonly title: string }[];
}

/**
 * AN-5 (analytics, "Dosah" of a chapter, AN-026/AN-027): who owns a chapter and which subchapters its current content has
 * (level-1 headers, `buildOutline` of @mish/content: the same ids the reading progress and the learning statements
 * carry). Any state, no authorization (the caller authorizes its own operation). `null` = no such chapter. A port of its
 * own, not a method of `ChaptersPublicApi`, so the fakes of that API in other modules' tests stay as they are (like
 * `ChaptersPublishedCount`).
 */
export abstract class ChapterOutlineSource {
  abstract getOutline(chapterId: string): Promise<ChapterOutlineView | null>;
}

@Injectable()
export class ChapterOutlineSourceImpl extends ChapterOutlineSource {
  constructor(private readonly chapters: ChaptersService) {
    super();
  }

  override async getOutline(chapterId: string): Promise<ChapterOutlineView | null> {
    const doc = await this.chapters.get(chapterId);
    if (doc === null) return null;
    return {
      ownerId: doc.ownerId,
      subchapters: buildOutline(doc.content).subchapters.map((s) => ({ id: s.id, title: s.title })),
    };
  }
}
