import { BSON, type ClientSession, type Collection, type Db, type MongoClient } from 'mongodb';
import {
  err,
  noteIdempotentWrite,
  ok,
  TransactionAbort,
  withTransaction,
  type AppError,
  type Result,
} from '@mish/service-kit';
import {
  CONTENT_WRITE_BSON_BUDGET,
  OTHER_WRITE_BSON_BUDGET,
  type AccessGrantDocument,
  type ChapterDocument,
} from './chapter';
import { recordVersion } from './versions/versions';

/** Where a write goes: the app's pool, or a job's own pool fenced by its lease. */
export interface ChapterPool {
  readonly client: MongoClient;
  readonly db: Db;
  readonly collection: Collection<ChapterDocument>;
  /** First in every transaction. */
  readonly fence?: (session: ClientSession) => Promise<void>;
  /** Last in the transaction that inserts or changes a chapter. */
  readonly succeed?: (session: ClientSession) => Promise<void>;
}

/** A write decided again on the chapter read in the write's transaction; an error refuses it. */
export type WriteCheck = (doc: ChapterDocument) => AppError | null;

/**
 * The writes of a chapter's `version` in one pool: insert, conditional change with the history record, conditional
 * removal. Each is one transaction, fenced by the pool; what else belongs to it (other documents, events) is the
 * caller's callback, which runs inside and may run again (service-kit `withTransaction`). A `TransactionAbort` thrown
 * there is answered as its error.
 */
export class ChapterStore {
  constructor(private readonly pool: ChapterPool) {}

  get db(): Db {
    return this.pool.db;
  }

  load(id: string): Promise<ChapterDocument | null> {
    return this.pool.collection.findOne({ _id: id });
  }

  /** A new chapter, `doc` as given. */
  async insert(
    doc: ChapterDocument,
    alongside: (session: ClientSession) => Promise<void>,
  ): Promise<Result<ChapterDocument, AppError>> {
    if (BSON.calculateObjectSize(doc) > CONTENT_WRITE_BSON_BUDGET) return err(DOCUMENT_TOO_LARGE);
    return this.transaction(async (session) => {
      await this.pool.collection.insertOne(doc, { session });
      await noteIdempotentWrite(session, { id: doc._id });
      await alongside(session);
      await this.pool.succeed?.(session);
      return doc;
    });
  }

  /**
   * One versioned write: re-read the chapter, let `change` write it (with `set`, conditionally on the expected
   * version); a version mismatch aborts with VERSION_CONFLICT (currentVersion), a vanished chapter with NOT_FOUND.
   * `check` comes before the version. `history`: a save of the content, whose previous state goes to the version
   * history in this same transaction (CH-042); state, owner and grant changes are not saves of the content.
   */
  write(
    id: string,
    expected: number,
    change: (session: ClientSession, before: ChapterDocument) => Promise<ChapterDocument>,
    options: { readonly history?: boolean; readonly check?: WriteCheck | undefined } = {},
  ): Promise<Result<ChapterDocument, AppError>> {
    return this.transaction(async (session) => {
      const before = await this.pool.collection.findOne({ _id: id }, { session });
      if (before === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      const refused = options.check?.(before) ?? null;
      if (refused !== null) throw new TransactionAbort(refused);
      if (before.version !== expected) {
        throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: before.version } });
      }
      if (options.history) await recordVersion(this.pool.db, session, before);
      const after = await change(session, before);
      await noteIdempotentWrite(session, { id: id });
      await this.pool.succeed?.(session);
      return after;
    });
  }

  /** Inside `write`: `$set` + version +1, conditional on the version read there (a concurrent writer conflicts). */
  async set(
    session: ClientSession,
    before: ChapterDocument,
    set: Partial<ChapterDocument>,
    pushGrants: readonly AccessGrantDocument[] = [],
  ): Promise<ChapterDocument> {
    // DEVCR-M2-5 MINOR-2: the stored document must fit Mongo's BSON limit; check the document this write would leave.
    const projected = { ...before, ...set, accessGrants: [...before.accessGrants, ...pushGrants] };
    const budget = set.content === undefined ? OTHER_WRITE_BSON_BUDGET : CONTENT_WRITE_BSON_BUDGET;
    if (BSON.calculateObjectSize(projected) > budget) throw new TransactionAbort(DOCUMENT_TOO_LARGE);
    const after = await this.pool.collection.findOneAndUpdate(
      { _id: before._id, version: before.version },
      {
        $set: { ...set, updated: new Date() },
        $inc: { version: 1 },
        ...(pushGrants.length === 0 ? {} : { $push: { accessGrants: { $each: [...pushGrants] } } }),
      },
      { session, returnDocument: 'after' },
    );
    if (after === null) throw new TransactionAbort(await this.conflictOrMissing(before._id));
    return after;
  }

  /** Removes the chapter only at `version`; answers the removed document. */
  async remove(
    id: string,
    version: number,
    alongside: (session: ClientSession, removed: ChapterDocument) => Promise<void>,
  ): Promise<Result<ChapterDocument, AppError>> {
    try {
      return ok(
        await withTransaction(this.pool.client, async (session) => {
          await this.pool.fence?.(session);
          const doc = await this.pool.collection.findOneAndDelete({ _id: id, version: { $eq: version } }, { session });
          if (doc === null) throw new TransactionAbort(await this.conflictOrMissing(id, session));
          await alongside(session, doc);
          return doc;
        }),
      );
    } catch (e) {
      if (e instanceof TransactionAbort) return err(e.appError);
      throw e;
    }
  }

  /** Why a conditional write found no chapter. */
  async conflictOrMissing(id: string, session?: ClientSession): Promise<AppError> {
    const now = await this.pool.collection.findOne({ _id: id }, session === undefined ? {} : { session });
    return now === null ? { code: 'NOT_FOUND' } : { code: 'VERSION_CONFLICT', params: { currentVersion: now.version } };
  }

  /** The fenced transaction of a write of the document: an abort is its error, a too large document CONTENT_INVALID. */
  private async transaction(
    work: (session: ClientSession) => Promise<ChapterDocument>,
  ): Promise<Result<ChapterDocument, AppError>> {
    try {
      return ok(
        await withTransaction(this.pool.client, async (session) => {
          await this.pool.fence?.(session);
          return work(session);
        }),
      );
    } catch (e) {
      if (e instanceof TransactionAbort) return err(e.appError);
      if (isTooLarge(e)) return err(DOCUMENT_TOO_LARGE);
      throw e;
    }
  }
}

/** The stored chapter would exceed Mongo's document limit: reported on the content, like parseContent's budget. */
const DOCUMENT_TOO_LARGE: AppError = {
  code: 'CONTENT_INVALID',
  errors: [{ pointer: '/content', code: 'CONTENT_INVALID', params: { reason: 'document-too-large' } }],
};

/**
 * Mongo refused a document over 16 MiB, as probed against mongo 8.0.38 and driver 7 (chapters.test.ts): the server's
 * 10334 (BSONObjectTooLarge, insert), 17419/17420 (the document an update or upsert would leave is too large), the
 * driver's BSONError, or the RangeError ERR_OUT_OF_RANGE of the BSON serializer when the whole command is over its
 * buffer. Only consulted around chapter writes, where nothing else raises those.
 */
export function isTooLarge(e: unknown): boolean {
  const error = e as { code?: unknown; name?: unknown; message?: unknown } | null;
  if (error === null || typeof error !== 'object') return false;
  if (error.code === 10334 || error.code === 17419 || error.code === 17420) return true;
  if (error.name === 'RangeError' && error.code === 'ERR_OUT_OF_RANGE') return true;
  return error.name === 'BSONError' && /larger than the maximum|too large/i.test(String(error.message));
}
