import { Inject, Injectable } from '@nestjs/common';
import { searchWords } from '@mish/content';
import type { Collection, Filter, MongoClient } from 'mongodb';
import { isDuplicateKey, KIT_MONGO, type Role } from '@mish/service-kit';
import { literalRegex } from '../../shared/query-text';
import {
  LAST_SEEN_INTERVAL_MS,
  nameKey,
  USERS_COLLECTION,
  type KnownUserDocument,
  type ListQuery,
  PEOPLE_WORDS_MAX,
  type PeopleQuery,
  type SeenUser,
  type StudentQuery,
} from './user';

/** A known user as other modules see them (UsersPublicApi.profiles). */
export interface UserProfile {
  readonly name: string;
  readonly login: string | null;
  /** In the searchStudents population: `student` without `teacher` and `admin` (R61, S7). */
  readonly student: boolean;
}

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
        {
          $set: {
            name: user.name,
            nameKey: nameKey(user.name),
            login: user.login,
            loginKey: user.login === null ? null : nameKey(user.login),
            roles: user.roles,
            lastSeen: now,
          },
        },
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

  /**
   * searchStudents (AUTH-026, R61, S7): known users whose last token had `student` and neither `teacher` nor `admin`
   * (every signed-in user has `student`, the realm's default role), `q` as a literal substring of the normalized name
   * or login, sorted by name, at most `size` (≤ 20) and no total, so the whole list cannot be paged out this way.
   */
  async searchStudents(query: StudentQuery): Promise<KnownUserDocument[]> {
    const q = literalRegex(nameKey(query.q));
    return this.collection
      .find(
        {
          $and: [
            { roles: 'student' },
            { roles: { $nin: ['teacher', 'admin'] } },
            { $or: [{ nameKey: { $regex: q } }, { loginKey: { $regex: q } }] },
          ],
        },
        { projection: { name: 1, login: 1, nameKey: 1 } },
      )
      .sort({ nameKey: 1, _id: 1 })
      .limit(query.size)
      .toArray();
  }

  /**
   * searchTeachers (Po v1, CRS-024, R86, S7): known users whose last token had `teacher` (an admin without it is not one,
   * D2), `q` as in searchStudents, sorted by name, at most `size` (≤ 20) and no total. A course owner adds co-owners
   * from this population; updateCourse checks the same (isTeacher).
   */
  async searchTeachers(query: StudentQuery): Promise<KnownUserDocument[]> {
    const q = literalRegex(nameKey(query.q));
    return this.collection
      .find(
        { $and: [{ roles: 'teacher' }, { $or: [{ nameKey: { $regex: q } }, { loginKey: { $regex: q } }] }] },
        { projection: { name: 1, login: 1, nameKey: 1 } },
      )
      .sort({ nameKey: 1, _id: 1 })
      .limit(query.size)
      .toArray();
  }

  /**
   * searchPeople (#1061, admin): known users of any role; every word of `q` is a literal substring of the normalized
   * name or login, in any order (surname first is usual in Czech), sorted by name. A person the directory no longer knows (never signed in, or erased) is not found.
   */
  async people(query: PeopleQuery): Promise<{ total: number; page: number; elements: KnownUserDocument[] }> {
    const words = [...new Set(searchWords(query.q))];
    const where: Filter<KnownUserDocument> = {
      $and: words.slice(0, PEOPLE_WORDS_MAX).map((word) => {
        const q = literalRegex(word);
        return { $or: [{ nameKey: { $regex: q } }, { loginKey: { $regex: q } }] };
      }),
    };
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

  /** getPerson (#1061, admin): the record of one known user, null when there is none. */
  person(id: string): Promise<KnownUserDocument | null> {
    return this.collection.findOne({ _id: { $eq: id } });
  }

  /** The realm roles of a known user's last token, null when there is no such user. */
  async rolesOf(id: string): Promise<readonly Role[] | null> {
    const doc = await this.collection.findOne({ _id: { $eq: id } }, { projection: { roles: 1 } });
    return doc === null ? null : doc.roles;
  }

  /**
   * id → name, login and whether the user is a student (the searchStudents population: `student` without `teacher` and
   * `admin`) of known users among `ids` (group members, CRS-015, R61); unknown ids are left out.
   */
  async profiles(ids: readonly string[]): Promise<ReadonlyMap<string, UserProfile>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const docs = await this.collection
      .find({ _id: { $in: unique } }, { projection: { name: 1, login: 1, roles: 1 } })
      .toArray();
    return new Map(
      docs.map((d) => [
        d._id,
        {
          name: d.name,
          login: d.login ?? null,
          student: d.roles.includes('student') && !d.roles.includes('teacher') && !d.roles.includes('admin'),
        },
      ]),
    );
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
