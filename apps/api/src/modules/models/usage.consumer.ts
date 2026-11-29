import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient, ObjectId } from 'mongodb';
import { KIT_MONGO, OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import {
  MODELS_COLLECTION,
  toObjectId,
  USAGE_COLLECTION,
  type ModelDocument,
  type PublicationState,
  type UsageDocument,
} from './model';

/** docs/events.md: `ChapterModelsChanged` and `ChapterDeleted` as `chapters` publishes them (version 1). */
interface ChapterModelsChanged {
  chapterId: string;
  name: string | null;
  state: PublicationState;
  modelIds: string[];
  version: number;
}
interface ChapterDeleted {
  chapterId: string;
  modelIds: string[];
  version: number;
}

export const USAGE_CONSUMER = 'models.usage';
/** Tombstones outlive the outbox's longest retry and its 7-day retention (docs/events.md "Náhrobek"). */
const TOMBSTONE_TTL_MS = 7 * 24 * 3600_000;

/**
 * The usage projection (ADR 0005 R27, docs/events.md): which chapters use which model. Idempotent by eventId (the
 * relay's dedup record commits with these writes, AS-04) and independent of order: a chapter's entry keeps the last
 * applied `version`, an older or equal event is dropped, and ChapterDeleted leaves a tombstone so a delayed change
 * cannot bring the chapter back.
 *
 * Each model document carries the chapters that use it (`usage.chapters`), written in the same transaction. That is what
 * makes deleting a model safe (MOD-010, W7-B): the delete is one conditional write on the model document ("no usage"),
 * and this consumer writes the same document, so the two conflict and one retries. Only models that exist at commit
 * are recorded, hence a deleted model never has a recorded use.
 */
@Injectable()
export class UsageConsumer implements OnModuleInit, EventConsumer {
  readonly name = USAGE_CONSUMER;
  readonly types = ['ChapterModelsChanged', 'ChapterDeleted'] as const;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly relay: OutboxRelay,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const db = this.mongo.db();
    const usage = db.collection<UsageDocument>(USAGE_COLLECTION);
    const models = db.collection<ModelDocument>(MODELS_COLLECTION);
    const data = event.data as ChapterModelsChanged | ChapterDeleted;
    const chapterId = data.chapterId;
    const prev = await usage.findOne({ _id: chapterId }, { session });
    if (prev !== null && prev.version >= data.version) return; // older, repeated, or after the tombstone

    const deleted = event.type === 'ChapterDeleted';
    const wanted = deleted ? [] : [...new Set((data as ChapterModelsChanged).modelIds)];
    const wantedOids = wanted.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const existing = await models.find({ _id: { $in: wantedOids } }, { session, projection: { _id: 1 } }).toArray();
    const keep = existing.map((m) => m._id);
    const keepIds = keep.map((o) => o.toHexString());

    // Drop the chapter from every model it was recorded on, then record it on the models it uses now.
    const before = [...new Set([...(prev?.modelIds ?? []), ...(deleted ? (data as ChapterDeleted).modelIds : [])])];
    const beforeOids = before.map(toObjectId).filter((o): o is ObjectId => o !== null);
    await models.updateMany(
      { _id: { $in: [...beforeOids, ...keep] } },
      { $pull: { 'usage.chapters': { id: chapterId } } },
      { session },
    );
    if (!deleted && keep.length > 0) {
      const changed = data as ChapterModelsChanged;
      await models.updateMany(
        { _id: { $in: keep } },
        { $push: { 'usage.chapters': { id: chapterId, name: changed.name, state: changed.state } } },
        { session },
      );
    }
    await usage.updateOne(
      { _id: chapterId },
      {
        $set: deleted
          ? {
              version: data.version,
              deleted: true,
              modelIds: [],
              name: null,
              state: null,
              expireAt: new Date(Date.now() + TOMBSTONE_TTL_MS),
            }
          : {
              version: data.version,
              deleted: false,
              modelIds: keepIds,
              name: (data as ChapterModelsChanged).name,
              state: (data as ChapterModelsChanged).state,
            },
        ...(deleted ? {} : { $unset: { expireAt: '' } }),
      },
      { session, upsert: true },
    );
  }
}
