// Areas the chapter may link to (#48, #49): built in the browser from the chapter's models as `listModelsByIds` returns
// them (detail with the served `Texture.areas`, R38, ADR 0009 R88), the same areas the server's gate checks, so the
// Kontrola panel reports exactly the AREA_LINK_MISSING findings the server would refuse on save. A link names the
// area by its stable id (CH-037); the colour is only for highlighting.
import type { AreaIndex } from '@mish/content';
import type { AreaChoice } from './adapter';

/** The fields of a model (generated `Model`) this module reads. */
export interface AreaModel {
  id?: string;
  name?: string | null;
  otherTextures?: readonly {
    id?: string;
    name?: string | null;
    areas?: readonly { areaId: string; color: string; name: string }[] | null;
  }[];
}

export interface AreaCatalog {
  /** For `checkChapter` (model id → texture id → area ids). */
  index: AreaIndex;
  /** For the area dialog, in model, texture and CSV order. */
  choices: AreaChoice[];
}

export function areaCatalog(models: readonly AreaModel[]): AreaCatalog {
  const index: Record<string, Record<string, string[]>> = {};
  const choices: AreaChoice[] = [];
  for (const model of models) {
    if (!model.id || Object.hasOwn(index, model.id)) continue;
    const textures: Record<string, string[]> = {};
    index[model.id] = textures;
    // FILE-011: areas come only from the other textures (the main texture has none, FILE-012).
    for (const texture of model.otherTextures ?? []) {
      if (!texture.id || !texture.areas?.length) continue;
      const ids: string[] = (textures[texture.id] ??= []);
      for (const area of texture.areas) {
        if (ids.includes(area.areaId)) continue;
        ids.push(area.areaId);
        choices.push({
          modelId: model.id,
          textureId: texture.id,
          areaId: area.areaId,
          color: area.color,
          modelName: model.name ?? '',
          textureName: texture.name ?? '',
          areaName: area.name,
        });
      }
    }
  }
  return { index, choices };
}
