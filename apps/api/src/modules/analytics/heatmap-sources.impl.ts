import { Injectable } from '@nestjs/common';
import { ModelOwnerSource, ModelsPublicApi } from '../models';
import { SelectionHeatmapSources, type HeatmapModel } from './heatmap.controller';

/**
 * The real port of the heatmap (PV-9): composed from what `models` exports (AR-03), nothing read from
 * their collections. The textures and the version come from `getModelForQuiz` (ids only, never names or CSV, S3): a model
 * without files has no texture, so any `textureId` is 404 after authorization.
 */
@Injectable()
export class SelectionHeatmapSourcesImpl extends SelectionHeatmapSources {
  constructor(
    private readonly owners: ModelOwnerSource,
    private readonly models: ModelsPublicApi,
  ) {
    super();
  }

  override async model(modelId: string): Promise<HeatmapModel | null> {
    const owner = await this.owners.getOwner(modelId);
    if (owner === null) return null;
    const files = await this.models.getModelForQuiz(modelId);
    return {
      ownerId: owner.ownerId,
      version: files?.version ?? 1,
      textureIds: files?.textures.map((t) => t.textureId) ?? [],
    };
  }

  override now(): Date {
    return new Date();
  }
}
