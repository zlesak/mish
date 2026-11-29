import { Injectable } from '@nestjs/common';
import { areasOf } from '@mish/model-files';
import { ModelsService } from './models.service';
import { MODEL_NAME_SEARCH_LIMIT, ModelsPublicApi, type ModelAreas, type PublishedModelRef } from './public-api';

/** The module's public API for `chapters` (index.ts, AR-03). Reads primary data, no authorization (the caller's job). */
@Injectable()
export class ModelsPublicApiImpl extends ModelsPublicApi {
  constructor(private readonly models: ModelsService) {
    super();
  }

  override getPublishedModels(ids: readonly string[]): Promise<readonly PublishedModelRef[]> {
    return this.models.publishedModels(ids);
  }

  override async getAreas(modelId: string): Promise<ModelAreas | null> {
    const doc = await this.models.get(modelId);
    return doc === null ? null : areasOf(doc);
  }

  override findModelIdsByName(q: string, limit = MODEL_NAME_SEARCH_LIMIT): Promise<readonly string[]> {
    const bound = Math.max(1, Math.min(MODEL_NAME_SEARCH_LIMIT, Math.floor(limit)));
    return this.models.findIdsByName(q, bound);
  }

  override getModelNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return this.models.names(ids);
  }
}
