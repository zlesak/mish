import { Injectable } from '@nestjs/common';
import { ModelsService } from './models.service';

/**
 * Area names of ONE texture of the model's CURRENT version: stable area id (ADR 0009 R88) → name. Other textures only,
 * as in `getAreas` (the main texture carries the picture); any state, no authorization (the caller has authorized its
 * own operation). `null` = the model or the texture does not exist; an area the model no longer has is simply absent.
 * For "Problémové oblasti" (AN-028, current names by design); results show the names of their own snapshot (MOD-033).
 * A port of its own, not a method of `ModelsPublicApi`, so the fakes of that API in other modules' tests stay as they
 * are (like `ModelsPublishedCount`).
 */
export abstract class ModelAreaNames {
  abstract getAreaNames(modelId: string, textureId: string): Promise<ReadonlyMap<string, string> | null>;
}

@Injectable()
export class ModelAreaNamesImpl extends ModelAreaNames {
  constructor(private readonly models: ModelsService) {
    super();
  }

  override async getAreaNames(modelId: string, textureId: string): Promise<ReadonlyMap<string, string> | null> {
    const doc = await this.models.get(modelId);
    const texture = doc?.otherTextures.find((t) => t.id === textureId);
    if (doc === null || texture === undefined) return null;
    return new Map((texture.areas ?? []).map((a) => [a.areaId, a.name]));
  }
}
