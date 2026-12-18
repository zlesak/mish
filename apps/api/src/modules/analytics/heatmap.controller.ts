import { Controller, Get, Header, Inject, Injectable, Param, Query } from '@nestjs/common';
import type { Request } from 'express';
import type { MongoClient } from 'mongodb';
import { z } from 'zod';
import {
  KIT_MONGO,
  LoadedResource,
  Operation,
  ProblemException,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import { objectors } from './exclusions';
import { heatmapCutoff, selectionHeatmap, type ModelSelectionHeatmap } from './heatmap';

/** A model as the heatmap needs it: its owner (the matrix fact), its current version and the ids of its textures. */
export interface HeatmapModel {
  readonly ownerId: string | null;
  readonly version: number;
  readonly textureIds: readonly string[];
}

/**
 * What the heatmap (#326, PV-9) needs from outside: the model from `models`, as a port `analytics` owns (AR-03, AR-06),
 * and the clock of the daily cut-off; the real one is heatmap-sources.impl.ts, tests give a fake. Nothing here
 * authorizes.
 */
export abstract class SelectionHeatmapSources {
  /** null = no such model, or no files yet (nothing was ever shown, so nothing was picked). */
  abstract model(modelId: string): Promise<HeatmapModel | null>;
  /** Now, for the daily cut-off (heatmapCutoff). */
  abstract now(): Date;
}
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const id = z.string().regex(ID);

/** docs/api/analytics.yaml getModelSelectionHeatmap: the query, checked after authorization (AUTH-021). */
export const heatmapQuerySchema = z.object({
  textureId: id,
  context: z.enum(['model', 'quiz']).default('model'),
  quizId: z.string().optional(),
});

function parseQuery(raw: unknown): z.output<typeof heatmapQuerySchema> {
  const parsed = heatmapQuerySchema.safeParse(raw);
  if (!parsed.success)
    throw new ProblemException({
      code: 'REQUEST_INVALID',
      errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
    });
  // The quiz context is planned (contract `x-mish-status: planned`, round 3, DEVCR-PV-9 MAJOR-1 option b): the quiz
  // owner sees each attempt with its time (R49), so polling it after an attempt would give that student's exploratory
  // clicks. Refused, not ignored: answering a quiz question with the model context's picks would mislead.
  const planned = [
    ...(parsed.data.context === 'quiz' ? [{ parameter: 'context', code: 'PLANNED' }] : []),
    ...(parsed.data.quizId === undefined ? [] : [{ parameter: 'quizId', code: 'PLANNED' }]),
  ];
  if (planned.length > 0) throw new ProblemException({ code: 'REQUEST_INVALID', errors: planned });
  return parsed.data;
}

/** checkOrder step "load" (AUTH-021): the model's owner as the matrix fact `owner`; an unknown model is 404. */
@Injectable()
export class SelectionHeatmapLoader implements ResourceLoader {
  constructor(private readonly sources: SelectionHeatmapSources) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const modelId = request.params['modelId'];
    if (typeof modelId !== 'string' || !ID.test(modelId))
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'modelId', code: 'PATTERN' }] });
    const model = await this.sources.model(modelId);
    if (model === null) return undefined;
    return { entity: model, ownerId: model.ownerId, audit: { type: 'model', id: modelId } };
  }
}

/**
 * getModelSelectionHeatmap (ADR 0009 R90; AN-066…AN-069). The guard decides `model.read-selection-heatmap` (owner of the
 * model, administrator); only then the query is checked (400) and the texture looked up (404). Only the model context
 * (picks in the model detail); the quiz context is planned and refused (parseQuery).
 *
 * Time differencing (DEVCR-PV-9 MAJOR-1): exact counts polled before and after one student's session gave that student's
 * cells. Hence only picks stored before midnight Europe/Prague of today count (heatmapCutoff), so the answer changes at
 * most once a day and mixes everyone of that day, and counts leave only in bands (5-9, 10-19, 20-49, 50+), so one more
 * learner shows only where a band edge is crossed. What remains: the owner can still empty the map with a model edit
 * (a new version) and read the next day which cells reached a band; one student alone is never shown (k >= 5 per cell
 * and overall), but a crossing (4 → 5, 9 → 10, …) on a day when the owner knows only one student worked is attributable
 * to that student (docs/analytics.md, "Heatmapa výběrů"). No other filter (group, course, attempt, time range): each
 * would give two answers differing by one student (DEVCR-PV-5 MAJOR-1).
 */
@Controller('analytics')
export class SelectionHeatmapController {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly sources: SelectionHeatmapSources,
  ) {}

  @Get('models/:modelId/selection-heatmap')
  @Operation('getModelSelectionHeatmap', { load: SelectionHeatmapLoader })
  // Personal-data aggregate: never stored by a shared cache. The body (and the ETag Express derives from it) changes
  // only with the daily cut-off, never with a pick made today.
  @Header('Cache-Control', 'private, no-store')
  async heatmap(
    @Param('modelId') modelId: string,
    @Query() raw: Record<string, unknown>,
    @LoadedResource() resource: ResourceFacts,
  ): Promise<ModelSelectionHeatmap> {
    const query = parseQuery(raw);
    const model = resource.entity as HeatmapModel;
    if (!model.textureIds.includes(query.textureId)) throw new ProblemException({ code: 'NOT_FOUND' });
    return selectionHeatmap(
      this.mongo.db(),
      { modelId, textureId: query.textureId, modelVersion: model.version, ...heatmapCutoff(this.sources.now()) },
      await objectors(this.mongo.db()),
    );
  }
}
