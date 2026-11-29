import { Inject, Injectable } from '@nestjs/common';
import type { ChapterContent } from '@mish/content';
import { KIT_MATRIX, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { pendingFilterFor, readFilter } from './access';
import type { PublicationState } from './chapter';
import { ChaptersService } from './chapters.service';

/** What the search index reads of a chapter (R26): the current primary data, never an event's copy. */
export interface ChapterForIndex {
  readonly id: string;
  readonly name: string;
  readonly state: PublicationState;
  readonly version: number;
  readonly content: ChapterContent;
}

/**
 * Public API of `chapters` for other modules (AR-03, ADR 0005 R26): `search` rebuilds its index from primary data and
 * filters its hits by the caller's read access with the same filter as `listChapters` (matrix `chapter.read-*`).
 */
export abstract class ChaptersPublicApi {
  /** Every chapter (any state), one at a time, for `reindexSearch`. */
  abstract iterateChaptersForIndex(): AsyncIterable<ChapterForIndex>;
  /** The ids among `ids` the caller may read, in the order of `ids`, each once. */
  abstract filterReadable(principal: Principal, ids: readonly string[]): Promise<string[]>;
}

@Injectable()
export class ChaptersPublicApiImpl extends ChaptersPublicApi {
  constructor(
    private readonly chapters: ChaptersService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {
    super();
  }

  async *iterateChaptersForIndex(): AsyncIterable<ChapterForIndex> {
    const cursor = this.chapters.collection
      .find({}, { projection: { name: 1, state: 1, version: 1, content: 1 } })
      .sort({ _id: 1 });
    for await (const doc of cursor) {
      yield { id: doc._id, name: doc.name, state: doc.state, version: doc.version, content: doc.content };
    }
  }

  async filterReadable(principal: Principal, ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const access = readFilter(pendingFilterFor(this.matrix, 'listChapters', principal), principal, new Date());
    if (access === null) return [];
    const readable = await this.chapters.collection
      .find({ $and: [access, { _id: { $in: unique } }] }, { projection: { _id: 1 } })
      .toArray();
    const set = new Set(readable.map((d) => d._id));
    return unique.filter((id) => set.has(id));
  }
}
