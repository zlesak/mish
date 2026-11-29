import { Inject, Injectable } from '@nestjs/common';
import type { Collection, Filter, MongoClient } from 'mongodb';
import { isDuplicateKey, KIT_MONGO } from '@mish/service-kit';
import { literalRegex } from '../../shared/query-text';
import {
  LAST_SEEN_INTERVAL_MS,
  nameKey,
  USERS_COLLECTION,
  type KnownUserDocument,
  type ListQuery,
  type SeenUser,
} from './user';

/** The users module's clock (AR-05: time at the edge; tests move it). */
export const USERS_CLOCK = Symbol('mish.users.clock');
export type Clock = () => Date;

/** Bound of the in-process "written recently" memo; above it, stale entries are dropped. */
const MEMO_LIMIT = 10_000;

/**
 * Known users (ADR 0005 R32). `record` writes a user at most once per LAST_SEEN_INTERVAL_MS: an in-process memo skips
 * the database on the hot path, and the write itself is conditional on the stored `lastSeen`, so several app instances
 * (or a restarted one) keep the same limit.
 */
@Injectable()
export class UsersService {
  private readonly written = new Map<string, number>();

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(USERS_CLOCK) private readonly clock: Clock,
  ) {}

  get collection(): Collection<KnownUserDocument> {
    return this.mongo.db().collection<KnownUserDocument>(USERS_COLLECTION);
  }

  /** Records a signed-in user; true when this call wrote. */
  async record(user: SeenUser): Promise<boolean> {
    const now = this.clock();
    const last = this.written.get(user.sub);
    if (last !== undefined && now.getTime() - last < LAST_SEEN_INTERVAL_MS) return false;
    const cutoff = new Date(now.getTime() - LAST_SEEN_INTERVAL_MS);
    let wrote: boolean;
    try {
      const res = await this.collection.updateOne(
        { _id: user.sub, lastSeen: { $lte: cutoff } },
        { $set: { name: user.name, nameKey: nameKey(user.name), roles: user.roles, lastSeen: now } },
        { upsert: true },
      );
      wrote = res.modifiedCount + res.upsertedCount > 0;
    } catch (e) {
      // The user exists with a lastSeen inside the interval (the filter missed, the upsert hit the _id): nothing to do.
      if (!isDuplicateKey(e)) throw e;
      wrote = false;
    }
    this.remember(user.sub, now.getTime());
    return wrote;
  }

  /** listUsers: users whose last token had `role`, `q` as a substring of the normalized name, sorted by name. */
  async list(query: ListQuery): Promise<{ total: number; page: number; elements: KnownUserDocument[] }> {
    const and: Filter<KnownUserDocument>[] = [{ roles: query.role }];
    const q = nameKey(query.q ?? '');
    if (q !== '') and.push({ nameKey: { $regex: literalRegex(q) } });
    const where: Filter<KnownUserDocument> = { $and: and };
    const [elements, total] = await Promise.all([
      this.collection
        .find(where)
        .sort({ nameKey: 1, _id: 1 })
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    return { total, page: query.page, elements };
  }

  async isTeacher(sub: string): Promise<boolean> {
    if (sub === '') return false;
    return (await this.collection.countDocuments({ _id: sub, roles: 'teacher' }, { limit: 1 })) > 0;
  }

  async displayNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const docs = await this.collection.find({ _id: { $in: unique } }, { projection: { name: 1 } }).toArray();
    return new Map(docs.map((d) => [d._id, d.name]));
  }

  /** #110: the user's record goes away; a later signed-in request records them again. */
  async erase(sub: string): Promise<void> {
    await this.collection.deleteOne({ _id: sub });
    this.written.delete(sub);
  }

  private remember(sub: string, at: number): void {
    if (this.written.size >= MEMO_LIMIT) {
      for (const [k, v] of this.written) if (at - v >= LAST_SEEN_INTERVAL_MS) this.written.delete(k);
      if (this.written.size >= MEMO_LIMIT) this.written.clear();
    }
    this.written.set(sub, at);
  }
}
