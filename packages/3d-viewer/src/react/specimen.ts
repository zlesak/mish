import { visibleAreas, offeredAreas, areaText, findArea, type AreaLabels, type ViewerArea } from './areas';
import type { TextureChoice } from './TextureList';

export interface SpecimenInput {
  areas: readonly ViewerArea[];
  areaLabels: AreaLabels;
  /** The host has its own control of the selection (a quiz): no list. */
  listHidden: boolean;
  /** The texture as far as offering areas goes (`offeringTexture`). */
  offeredTexture: string | null | undefined;
  textures: readonly TextureChoice[];
  /** The host has a texture switch. */
  switching: boolean;
}

/** What the panel and the row of the selection have for one model and texture (#668). */
export function specimen({ areas, areaLabels, listHidden, offeredTexture, textures, switching }: SpecimenInput) {
  const names = areaLabels === 'names';
  const all = listHidden ? [] : visibleAreas(areas, areaLabels);
  const offered = offeredAreas(all, offeredTexture);
  const count = (id: string | null) => (names && id !== null ? all.filter((a) => a.textureId === id).length : 0);
  return {
    offered,
    /** The textures to switch between, with the number of their areas after the name; `null` = no field. */
    choices:
      switching && textures.length > 1
        ? textures.map((t) => (count(t.id) ? { id: t.id, label: `${t.label} (${count(t.id)})` } : t))
        : null,
    /** The model has named areas, but the shown texture none. */
    noNamedAreas: names && switching && offered.length === 0 && all.length > 0,
  };
}

/**
 * The selection as the row says it. Where every texture's areas are offered (no texture switch) its texture is named
 * beside it: the same click can mean areas of different textures. Letters mode reads nothing but the letter.
 */
export function selectionTexture(
  area: ViewerArea | null | undefined,
  areas: readonly ViewerArea[],
  areaLabels: AreaLabels,
  offeredTexture: string | null | undefined,
): string | undefined {
  if (!area || areaLabels !== 'names' || offeredTexture !== undefined || !areaText(area, areaLabels)) return undefined;
  return (findArea(areas, area.textureId, area.color) ?? area).textureName;
}
