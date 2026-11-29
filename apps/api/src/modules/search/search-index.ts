import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { ChapterTextSearch } from '../chapters';
import { entries, matchFilter } from './search-entry';

/**
 * The public API of `search` for `chapters` (R26): ids of chapters whose indexed text contains every word of `q`. It
 * implements the `chapters` port ChapterTextSearch; the ids carry no authorization, `chapters` filters them.
 */
@Injectable()
export class ChapterSearchIndex extends ChapterTextSearch {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {
    super();
  }

  async matchChapterIds(q: string): Promise<readonly string[]> {
    const where = matchFilter(q);
    if (where === null) return [];
    const docs = await entries(this.mongo.db())
      .find(where, { projection: { _id: 1 } })
      .toArray();
    return docs.map((d) => d._id);
  }
}
