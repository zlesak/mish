import { Injectable } from '@nestjs/common';
import { areaOptions } from '@mish/model-files';
import { ModelsService } from './models.service';

/**
 * AN-023 (question analysis of `assessment`): colour (`#rrggbb`, lower case) → area name of ONE texture, from its CSV;
 * the first name when a colour repeats. Other textures only, as in `getAreas` (the main texture carries the picture);
 * any state, no authorization (the caller has authorized its own operation). `null` = the model or the texture does not
 * exist or has no CSV; an area the model no longer has is simply absent. A port of its own, not a method of
 * `ModelsPublicApi`, so the fakes of that API in other modules' tests stay as they are (like `ModelsPublishedCount`).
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
    if (doc === null || texture === undefined || texture.csvContent == null) return null;
    const names = new Map<string, string>();
    for (const o of areaOptions([{ id: modelId, otherTextures: [texture] }]))
      if (!names.has(o.color)) names.set(o.color, o.name);
    return names;
  }
}
