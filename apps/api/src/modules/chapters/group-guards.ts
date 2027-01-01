import type { ClientSession, Collection, Db } from 'mongodb';
import { GROUP_GUARD_TTL_MS, GROUP_GUARDS_COLLECTION, type GroupGuardDocument } from './chapter';

/**
 * The guard documents of the groups (`chapters_groups`, CRS-020). Every transaction that gives a group access writes
 * the group's guard, and so does the `GroupDeleted` consumer, which leaves its tombstone there: the two conflict and
 * one of them sees the other.
 */
export class GroupGuards {
  constructor(private readonly db: Db) {}

  private get collection(): Collection<GroupGuardDocument> {
    return this.db.collection<GroupGuardDocument>(GROUP_GUARDS_COLLECTION);
  }

  /** Writes the group's guard; true when its tombstone is there (the group is deleted). */
  async hold(groupId: string, session: ClientSession): Promise<boolean> {
    const guard = await this.collection.findOneAndUpdate(
      { _id: groupId },
      { $set: { expiresAt: expiry() }, $setOnInsert: { deletedAtVersion: null } },
      { upsert: true, returnDocument: 'after', session },
    );
    return guard !== null && guard.deletedAtVersion !== null;
  }

  /**
   * `hold` for many groups: every guard is written in one bulk write (the same upsert, so a concurrent GroupDeleted
   * still conflicts with this transaction), then read in one query. Answers the ids of the deleted ones.
   */
  async holdAll(ids: readonly string[], session: ClientSession): Promise<ReadonlySet<string>> {
    if (ids.length === 0) return new Set();
    const expiresAt = expiry();
    await this.collection.bulkWrite(
      ids.map((id) => ({
        updateOne: {
          filter: { _id: id },
          update: { $set: { expiresAt }, $setOnInsert: { deletedAtVersion: null } },
          upsert: true,
        },
      })),
      { session, ordered: false },
    );
    const deleted = await this.collection
      .find({ _id: { $in: [...ids] }, deletedAtVersion: { $ne: null } }, { projection: { _id: 1 }, session })
      .toArray();
    return new Set(deleted.map((g) => g._id));
  }

  /** The tombstone of a deleted group; a repeated or older delivery keeps the newest version. */
  async bury(groupId: string, version: number, session: ClientSession): Promise<void> {
    await this.collection.updateOne(
      { _id: groupId },
      { $max: { deletedAtVersion: version }, $set: { expiresAt: expiry() } },
      { upsert: true, session },
    );
  }
}

const expiry = (): Date => new Date(Date.now() + GROUP_GUARD_TTL_MS);
