import { Inject, Injectable } from '@nestjs/common';
import type { Document, MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { literalRegex } from '../../shared/query-text';
import { entries, type SearchPart } from './search-entry';
import { MAX_SNIPPETS, snippetsOf, type SearchSnippet } from './snippets';

/** No subchapter id looks like this (`^[A-Za-z0-9_-]{1,64}$`): the "nothing taken yet" and "no subchapter" marks. */
const NONE = '#none';
const NO_SUBCHAPTER = '#intro';

/**
 * PV-11 (#53): snippets of chapters from the search projection. Takes only chapters that already passed the access
 * filter of `chapters` (SRC-024): the controller asks with `readableQuickChapters`' result, never with the index's raw
 * hits, and the query itself reads no other entry (`_id $in`, DEVCR-PV-11 NIT-2).
 *
 * Bounded per request (DEVCR-PV-11 MINOR-3): the server picks, per chapter, the first segment of each of the first
 * MAX_SNIPPETS subchapters whose normalized text contains a word, and sends only those (each ≤ SEGMENT_LENGTH). With
 * `limit` ≤ 50 that is at most 150 segments.
 */
@Injectable()
export class SnippetService {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {}

  /**
   * id → snippets (SRC-022/023) of each readable chapter whose live entry has the chapter's current `version`. An entry
   * of another version gives `[]` (DEVCR-PV-11 MINOR-2: the consumer has not caught up; its text may be outdated).
   * `words` are normalized.
   */
  async forReadable(
    readable: readonly { readonly id: string; readonly version: number }[],
    words: readonly string[],
  ): Promise<ReadonlyMap<string, SearchSnippet[]>> {
    if (readable.length === 0 || words.length === 0) return new Map();
    const versions = new Map(readable.map((c) => [c.id, c.version] as const));
    const matches = { $or: words.map((w) => ({ $regexMatch: { input: '$$this.text', regex: literalRegex(w) } })) };
    const subchapter = { $ifNull: ['$$this.subchapterId', NO_SUBCHAPTER] };
    const pipeline: Document[] = [
      { $match: { _id: { $in: [...versions.keys()] }, deleted: false } },
      {
        $project: {
          version: 1,
          picked: {
            $reduce: {
              input: { $ifNull: ['$parts', []] },
              initialValue: { out: [], last: NONE },
              in: {
                $cond: [
                  {
                    $and: [
                      { $lt: [{ $size: '$$value.out' }, MAX_SNIPPETS] },
                      { $ne: [subchapter, '$$value.last'] },
                      matches,
                    ],
                  },
                  { out: { $concatArrays: ['$$value.out', ['$$this']] }, last: subchapter },
                  '$$value',
                ],
              },
            },
          },
        },
      },
      { $project: { version: 1, parts: '$picked.out' } },
    ];
    const docs = await entries(this.mongo.db())
      .aggregate<{ _id: string; version: number; parts: SearchPart[] }>(pipeline)
      .toArray();
    return new Map(
      docs.map((doc) => [doc._id, doc.version === versions.get(doc._id) ? snippetsOf(doc.parts, words) : []] as const),
    );
  }
}
