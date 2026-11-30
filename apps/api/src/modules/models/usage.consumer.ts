import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient, ObjectId } from 'mongodb';
import { KIT_MONGO, OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import {
  MODELS_COLLECTION,
  QUIZ_USAGE_COLLECTION,
  toObjectId,
  USAGE_COLLECTION,
  type ModelDocument,
  type PublicationState,
  type UsageDocument,
} from './model';

/**
 * docs/events.md: `ChapterModelsChanged` / `ChapterDeleted` as `chapters` publishes them and `QuizModelsChanged` /
 * `QuizDeleted` as `quizzes` does (version 1, ADR 0006 extension of R27). A "changed" event carries the full current
 * list of model ids, the name and the state; a "deleted" one the last model ids and the tombstone version.
 */
interface UsageChanged {
  name: string | null;
  state: PublicationState;
  modelIds: string[];
  version: number;
}
interface UsageDeleted {
  modelIds: string[];
  version: number;
}

/** One kind of user of a model: where its entries are tracked and which array of the model document lists it. */
interface UsageKind {
  readonly tracking: string;
  readonly field: 'usage.chapters' | 'usage.quizzes';
  readonly idOf: (data: Record<string, unknown>) => unknown;
  readonly deleted: string;
}
const CHAPTERS: UsageKind = {
  tracking: USAGE_COLLECTION,
  field: 'usage.chapters',
  idOf: (d) => d['chapterId'],
  deleted: 'ChapterDeleted',
};
const QUIZZES: UsageKind = {
  tracking: QUIZ_USAGE_COLLECTION,
  field: 'usage.quizzes',
  idOf: (d) => d['quizId'],
  deleted: 'QuizDeleted',
};
const KINDS: Readonly<Record<string, UsageKind>> = {
  ChapterModelsChanged: CHAPTERS,
  ChapterDeleted: CHAPTERS,
  QuizModelsChanged: QUIZZES,
  QuizDeleted: QUIZZES,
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
    const kind = Object.hasOwn(KINDS, event.type) ? KINDS[event.type] : undefined;
    if (kind === undefined) return;
    const db = this.mongo.db();
    const usage = db.collection<UsageDocument>(kind.tracking);
    const models = db.collection<ModelDocument>(MODELS_COLLECTION);
    const raw = (event.data ?? {}) as Record<string, unknown>;
    const id = kind.idOf(raw);
    const data = raw as unknown as UsageChanged & UsageDeleted;
    // A malformed event cannot be applied; dropping it beats a retry loop (it can never succeed).
    if (typeof id !== 'string' || typeof data.version !== 'number' || !Array.isArray(data.modelIds)) return;
    const prev = await usage.findOne({ _id: id }, { session });
    if (prev !== null && prev.version >= data.version) return; // older, repeated, or after the tombstone

    const deleted = event.type === kind.deleted;
    const wanted = deleted ? [] : [...new Set(data.modelIds.filter((m): m is string => typeof m === 'string'))];
    const wantedOids = wanted.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const existing = await models.find({ _id: { $in: wantedOids } }, { session, projection: { _id: 1 } }).toArray();
    const keep = existing.map((m) => m._id);
    const keepIds = keep.map((o) => o.toHexString());

    // Drop the entry from every model it was recorded on, then record it on the models it uses now.
    const before = [
      ...new Set([...(prev?.modelIds ?? []), ...(deleted ? data.modelIds.filter((m) => typeof m === 'string') : [])]),
    ];
    const beforeOids = before.map(toObjectId).filter((o): o is ObjectId => o !== null);
    await models.updateMany({ _id: { $in: [...beforeOids, ...keep] } }, { $pull: { [kind.field]: { id } } } as never, {
      session,
    });
    if (!deleted && keep.length > 0) {
      await models.updateMany(
        { _id: { $in: keep } },
        { $push: { [kind.field]: { id, name: data.name, state: data.state } } } as never,
        { session },
      );
    }
    await usage.updateOne(
      { _id: id },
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
          : { version: data.version, deleted: false, modelIds: keepIds, name: data.name, state: data.state },
        ...(deleted ? {} : { $unset: { expireAt: '' } }),
      },
      { session, upsert: true },
    );
  }
}
