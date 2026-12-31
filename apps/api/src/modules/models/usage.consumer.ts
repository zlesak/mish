import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient, ObjectId } from 'mongodb';
import { KIT_MONGO, OutboxRelay, readEvent, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { EVENTS } from '../../shared/events';
import {
  MODELS_COLLECTION,
  QUIZ_USAGE_COLLECTION,
  toObjectId,
  USAGE_COLLECTION,
  type ModelDocument,
  type UsageDocument,
} from './model';

/** One kind of user of a model: where its entries are tracked and which array of the model document lists it. */
interface UsageKind {
  readonly tracking: string;
  readonly field: 'usage.chapters' | 'usage.quizzes';
}
const CHAPTERS: UsageKind = {
  tracking: USAGE_COLLECTION,
  field: 'usage.chapters',
};
const QUIZZES: UsageKind = {
  tracking: QUIZ_USAGE_COLLECTION,
  field: 'usage.quizzes',
};
export const USAGE_CONSUMER = 'models.usage';
/** Tombstones outlive the outbox's longest retry and its 7-day retention (docs/events.md "Náhrobek"). */
const TOMBSTONE_TTL_MS = 7 * 24 * 3600_000;

/**
 * The usage projection (ADR 0005 R27, ADR 0006 extension, docs/events.md): which chapters and quizzes use which model.
 * Idempotent by eventId (the relay's dedup record commits with these writes, AS-04) and independent of order: an
 * entry keeps the last applied `version`, an older or equal event is dropped, and a delete leaves a tombstone so a
 * delayed change cannot bring the chapter or quiz back.
 *
 * Each model document carries the chapters and quizzes that use it (`usage.chapters`, `usage.quizzes`), written in the
 * same transaction. That is what makes deleting a model safe (MOD-010, W7-B): the delete is one conditional write on
 * the model document ("no usage"), and this consumer writes the same document, so the two conflict and one retries.
 * Only models that exist at commit are recorded, hence a deleted model never has a recorded use.
 */
@Injectable()
export class UsageConsumer implements OnModuleInit, EventConsumer {
  readonly name = USAGE_CONSUMER;
  readonly types = ['ChapterModelsChanged', 'ChapterDeleted', 'QuizModelsChanged', 'QuizDeleted'] as const;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly relay: OutboxRelay,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const read = readEvent(EVENTS, this.types, event);
    const { data } = read;
    const kind = 'chapterId' in data ? CHAPTERS : QUIZZES;
    const id = 'chapterId' in data ? data.chapterId : data.quizId;
    // A "changed" event carries the current name, state and models; a "deleted" one the last models and the tombstone.
    const change = read.type === 'ChapterModelsChanged' || read.type === 'QuizModelsChanged' ? read.data : null;
    const db = this.mongo.db();
    const usage = db.collection<UsageDocument>(kind.tracking);
    const models = db.collection<ModelDocument>(MODELS_COLLECTION);
    const prev = await usage.findOne({ _id: id }, { session });
    if (prev !== null && prev.version >= data.version) return; // older, repeated, or after the tombstone

    const wanted = change === null ? [] : [...new Set(change.modelIds)];
    const wantedOids = wanted.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const existing = await models.find({ _id: { $in: wantedOids } }, { session, projection: { _id: 1 } }).toArray();
    const keep = existing.map((m) => m._id);
    const keepIds = keep.map((o) => o.toHexString());

    // Drop the entry from every model it was recorded on, then record it on the models it uses now.
    const before = [...new Set([...(prev?.modelIds ?? []), ...(change === null ? data.modelIds : [])])];
    const beforeOids = before.map(toObjectId).filter((o): o is ObjectId => o !== null);
    await models.updateMany({ _id: { $in: [...beforeOids, ...keep] } }, { $pull: { [kind.field]: { id } } } as never, {
      session,
    });
    if (change !== null && keep.length > 0) {
      await models.updateMany(
        { _id: { $in: keep } },
        { $push: { [kind.field]: { id, name: change.name, state: change.state } } } as never,
        { session },
      );
    }
    await usage.updateOne(
      { _id: id },
      {
        $set:
          change === null
            ? {
                version: data.version,
                deleted: true,
                modelIds: [],
                name: null,
                state: null,
                expireAt: new Date(Date.now() + TOMBSTONE_TTL_MS),
              }
            : { version: data.version, deleted: false, modelIds: keepIds, name: change.name, state: change.state },
        ...(change === null ? {} : { $unset: { expireAt: '' } }),
      },
      { session, upsert: true },
    );
  }
}
