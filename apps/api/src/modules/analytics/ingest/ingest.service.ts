import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { buildOutline } from '@mish/content';
import type { ServerFlags } from '@mish/flags/server';
import {
  KIT_LOGGER,
  KIT_MONGO,
  LearningEventPublisher,
  learningStatementSchema,
  type LearningEventData,
  type LearningStatement,
  type Logger,
  type Principal,
} from '@mish/service-kit';
import { AssessmentPublicApi } from '../../assessment';
import { FEATURE_FLAGS } from '../../flags';
import { ChaptersPublicApi } from '../../chapters';
import { ModelsPublicApi } from '../../models';
import { preferencesOf } from '../preferences';
import { STATEMENTS_COLLECTION } from '../statements';
import { MAX_STORED_DURATION_MS, type LearningBatch, type LearningEventIn } from './schema';

export { MAX_STORED_DURATION_MS };

export const MAX_STORED_GESTURES = 10_000;
/** R81: UV of an area pick on a grid of 1/256 of the texture. */
export const UV_GRID = 256;

export const roundUv = (n: number): number => Math.round(n * UV_GRID) / UV_GRID;

export interface IngestOutcome {
  /** Statements written. */
  readonly stored: number;
  /** Events dropped because their object is not readable by the caller (AN-044). */
  readonly dropped: number;
  /** Why nothing of the batch was written, if so. */
  readonly ignored?: 'objection' | 'not-a-student';
}

/**
 * Turns a validated browser batch (T2) into learning statements (ADR 0008 R71: `subchapter-dwell` → `experienced`
 * subchapter, `model-view` → `interacted` model, `area-select` → `interacted` model-area) and writes them straight
 * into `analytics_statements` (the module owns the data: no outbox, R72 is for producers in other modules).
 * - Identity only from the token: the pseudonym of `principal.sub` (AN-040); the client never names a learner.
 * - Only students' records (AN-012); a learner with an objection gets nothing written (AN-050, checked here on every
 *   batch, not only by the client).
 * - Every object must be one the caller may read now (AN-044): a readable chapter whose current outline has the
 *   subchapter, a published model (students own no models; teachers' batches are not recorded at all) with that
 *   texture, and in a quiz a running attempt of the caller whose snapshot shows that model with that texture (the
 *   version recorded is the snapshot's, what the student saw). Anything else is dropped and only counted.
 * - Values are cut (AN-045) and the time is the server's (`ts` = receipt, never the client's clock).
 */
@Injectable()
export class LearningIngestService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    private readonly learning: LearningEventPublisher,
    private readonly chapters: ChaptersPublicApi,
    private readonly models: ModelsPublicApi,
    private readonly assessment: AssessmentPublicApi,
    @Inject(FEATURE_FLAGS) private readonly flags: ServerFlags,
  ) {}

  async ingest(principal: Principal, batch: LearningBatch): Promise<IngestOutcome> {
    const outcome = await this.process(principal, batch);
    // Counts only (S9): never the pseudonym, the subject or what an event said.
    this.logger.info(
      {
        'event.dataset': 'mish.analytics',
        'event.action': 'learning-ingest',
        'mish.analytics.received': batch.events.length,
        'mish.analytics.stored': outcome.stored,
        'mish.analytics.dropped': outcome.dropped,
        ...(outcome.ignored === undefined ? {} : { 'mish.analytics.ignored': outcome.ignored }),
      },
      'learning events received',
    );
    return outcome;
  }

  private async process(principal: Principal, batch: LearningBatch): Promise<IngestOutcome> {
    if (principal.roles.has('teacher') || principal.roles.has('admin'))
      return { stored: 0, dropped: 0, ignored: 'not-a-student' };
    const k = this.learning.learnerKeyOf(principal.sub);
    const db = this.mongo.db();
    if ((await preferencesOf(db).countDocuments({ _id: k, objection: true }, { limit: 1 })) > 0)
      return { stored: 0, dropped: 0, ignored: 'objection' };

    // AN-047: reading time the operator does not measure is not stored, whatever the browser sends.
    const events = (await this.flags.isEnabled('analytics.reading-time'))
      ? batch.events
      : batch.events.filter((e) => e.kind !== 'subchapter-dwell');
    const check = await this.readable(principal, events);
    const now = new Date();
    const docs: LearningStatement[] = [];
    for (const event of events) {
      const data = check(event);
      if (data === null) continue;
      // The kit's closed schema once more: the record has exactly the shape T1 records have (AN-002).
      const parsed = learningStatementSchema.parse({
        ...data,
        k,
        ts: now,
        c: { ...data.c, src: 'client', rel: batch.release },
      });
      docs.push({ ...parsed, _id: randomUUID(), stored: now });
    }
    if (docs.length > 0)
      await db.collection<LearningStatement>(STATEMENTS_COLLECTION).insertMany(docs, { ordered: false });
    return { stored: docs.length, dropped: batch.events.length - docs.length };
  }

  /**
   * Looks up every object of the batch once (distinct ids: at most 20 events) and returns the per-event mapping to a
   * statement, or null for an object the caller may not read.
   */
  private async readable(
    principal: Principal,
    events: readonly LearningEventIn[],
  ): Promise<
    (
      event: LearningEventIn,
    ) => (Omit<LearningEventData, 'k' | 'ts' | 'c'> & { c: Partial<LearningEventData['c']> }) | null
  > {
    const chapterIds = [...new Set(events.flatMap((e) => (e.kind === 'subchapter-dwell' ? [e.chapterId] : [])))];
    const subchapters = new Map<string, ReadonlySet<string>>();
    for (const chapterId of await this.chapters.filterReadable(principal, chapterIds)) {
      const chapter = await this.chapters.getChapterForIndex(chapterId);
      if (chapter !== null)
        subchapters.set(chapterId, new Set(buildOutline(chapter.content).subchapters.map((s) => s.id)));
    }

    const modelIds = [...new Set(events.flatMap((e) => (e.kind === 'subchapter-dwell' ? [] : [e.modelId])))];
    const published = new Map((await this.models.getPublishedModels(modelIds)).map((m) => [m.id, m.version] as const));
    const textures = new Map<string, ReadonlySet<string>>();
    for (const modelId of new Set(
      events.flatMap((e) => (e.kind === 'area-select' && e.context === 'model' ? [e.modelId] : [])),
    )) {
      if (!published.has(modelId)) continue;
      const files = await this.models.getModelForQuiz(modelId);
      textures.set(modelId, new Set(files?.textures.map((t) => t.textureId) ?? []));
    }
    // A pick in a quiz: the caller's running attempt shows that model with that texture; its frozen version is recorded.
    const running = new Map<string, number | null>();
    const attemptKey = (e: { quizId?: string; modelId: string; textureId: string }) =>
      `${e.quizId}/${e.modelId}/${e.textureId}`;
    for (const e of events) {
      if (e.kind !== 'area-select' || e.context !== 'quiz' || e.quizId === undefined) continue;
      const key = attemptKey(e);
      if (!running.has(key))
        running.set(
          key,
          await this.assessment.runningAttemptModelVersion(principal.sub, e.quizId, e.modelId, e.textureId),
        );
    }

    return (event) => {
      switch (event.kind) {
        case 'subchapter-dwell':
          if (subchapters.get(event.chapterId)?.has(event.subchapterId) !== true) return null;
          return {
            v: 'experienced',
            o: { t: 'subchapter', id: event.subchapterId, p: event.chapterId },
            r: { durationMs: Math.min(event.durationMs, MAX_STORED_DURATION_MS) },
            c: { chapterId: event.chapterId },
          };
        case 'model-view': {
          const version = published.get(event.modelId);
          if (version === undefined) return null;
          return {
            v: 'interacted',
            o: { t: 'model', id: event.modelId },
            r: {
              durationMs: Math.min(event.durationMs, MAX_STORED_DURATION_MS),
              rot: Math.min(event.rot, MAX_STORED_GESTURES),
              zoom: Math.min(event.zoom, MAX_STORED_GESTURES),
              tex: Math.min(event.tex, MAX_STORED_GESTURES),
            },
            c: { modelId: event.modelId, modelVersion: version },
          };
        }
        case 'area-select': {
          const inQuiz = event.context === 'quiz';
          const version = inQuiz
            ? event.quizId === undefined
              ? undefined
              : (running.get(attemptKey(event)) ?? undefined)
            : textures.get(event.modelId)?.has(event.textureId) === true
              ? published.get(event.modelId)
              : undefined;
          if (version === undefined) return null;
          // `o.id` is the texture's stable id (ADR 0009 R88, MOD-029): kept across replacements, so `c.modelVersion`
          // is what ties the UV to one version of the texture's picture (the heatmap counts one version, AN-069).
          return {
            v: 'interacted',
            o: { t: 'model-area', id: event.textureId, p: event.modelId },
            r: { uv: [roundUv(event.uv[0]), roundUv(event.uv[1])] },
            c: {
              modelId: event.modelId,
              modelVersion: version,
              ...(inQuiz ? { quizId: event.quizId } : {}),
            },
          };
        }
      }
    };
  }
}
