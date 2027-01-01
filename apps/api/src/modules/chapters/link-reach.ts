import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { z } from 'zod';
import { KIT_MONGO, type Principal } from '@mish/service-kit';
import { queryValues } from '../../shared/query-values';
import { notOver } from '../../shared/access-loss';
import { CHAPTERS_COLLECTION, idSchema, type ChapterDocument } from './chapter';
import { GroupDirectory } from './ports';

/** The distinct targets the editor looks up in one chapter (MAX_TARGET_LOOKUPS there). */
const MAX_LINK_TARGETS = 25;
const MAX_READER_GROUPS = 100;

const flag = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

/** getChapterLinkReach: the linked chapters and the readers they are to be compared with. */
export const linkReachQuerySchema = z.object({
  chapterId: queryValues(idSchema, MAX_LINK_TARGETS),
  everybody: flag,
  students: flag,
  groupId: queryValues(idSchema, MAX_READER_GROUPS),
});
export type LinkReachQuery = z.infer<typeof linkReachQuerySchema>;

/**
 * CH-070: which of the linked published chapters some readers may not open. Only kinds of access are compared: a
 * chapter open to all signed-in covers everybody, a group covers itself, and in another teacher's chapter only a
 * group the caller may see (CRS-019); single students are covered by "all" alone. A grant that is not over covers,
 * also one that starts later; dates are not compared. The answer names the chapters, never who has access to them.
 */
@Injectable()
export class ChapterLinkReach {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly groups: GroupDirectory,
  ) {}

  async restricted(query: LinkReachQuery, principal: Principal): Promise<string[]> {
    const { chapterId: ids = [], everybody, students, groupId: groupIds = [] } = query;
    if (ids.length === 0 || (!everybody && !students && groupIds.length === 0)) return [];
    const visible = groupIds.length === 0 ? null : await this.groups.visibleGroupIds(principal, groupIds);
    const docs = await this.mongo
      .db()
      .collection<ChapterDocument>(CHAPTERS_COLLECTION)
      .find({ _id: { $in: ids }, state: 'published' }, { projection: { accessGrants: 1, ownerId: 1 } })
      .toArray();
    const now = new Date();
    const restricted = new Set<string>();
    for (const doc of docs) {
      const held = doc.accessGrants.filter((g) => notOver(g, now));
      if (held.some((g) => g.target.type === 'all-authenticated')) continue;
      // The owner lists the grants of her chapter with the ids of their groups, whoever the groups belong to.
      const manages = doc.ownerId === principal.sub;
      const covered = (id: string) =>
        (manages || visible?.has(id) === true) &&
        held.some((g) => g.target.type === 'group' && g.target.groupId === id);
      if (everybody || students || !groupIds.every(covered)) restricted.add(doc._id);
    }
    return ids.filter((id) => restricted.has(id));
  }
}
