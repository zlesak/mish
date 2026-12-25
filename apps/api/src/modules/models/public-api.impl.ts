import { Inject, Injectable } from '@nestjs/common';
import { KIT_MATRIX, pendingFilterFor, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { areasOf } from '@mish/model-files';
import { ModelsService } from './models.service';
import {
  MODEL_NAME_SEARCH_LIMIT,
  ModelsPublicApi,
  type ModelAreas,
  type ModelForQuiz,
  type PublishedModelRef,
} from './public-api';

/** The module's public API for `chapters` (index.ts, AR-03). Reads primary data, no authorization (the caller's job). */
@Injectable()
export class ModelsPublicApiImpl extends ModelsPublicApi {
  constructor(
    private readonly models: ModelsService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {
    super();
  }

  override getPictureIds(principal: Principal, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return this.models.pictureIds(ids, pendingFilterFor(this.matrix, 'downloadModelPicture', principal));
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

  override async getModelForQuiz(modelId: string): Promise<ModelForQuiz | null> {
    const doc = await this.models.get(modelId);
    if (doc === null || doc.files === null) return null;
    // Whitelist copy: id, file ids, primary flag. DerivedTexture also carries csvContent and names – never copied (S3).
    const textures = [...(doc.mainTexture ? [doc.mainTexture] : []), ...doc.otherTextures].map((t) => ({
      textureId: t.id,
      textureFileId: t.textureFileId,
      isPrimary: t.isPrimary === true,
    }));
    return { modelId: doc._id.toHexString(), version: doc.version, fileId: doc.viewerFileId ?? doc.files.id, textures };
  }
}
