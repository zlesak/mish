// CH-037 (ADR 0009 R88): an area link names the area by its stable id; the colour to highlight is today's colour of
// that area in the served model (`Texture.areas`), so a recoloured area still highlights and a removed one does not.
import type { AreaRef } from '@mish/content';

/** The fields of a model (generated `Model`) this reads. */
export interface ColoredAreaModel {
  id?: string;
  otherTextures?: readonly { id?: string; areas?: readonly { areaId: string; color: string }[] | null }[];
}

/** The current colour of the linked area, or null when the model, texture or area is not there. */
export function areaColorOf(models: readonly ColoredAreaModel[] | undefined, area: AreaRef): string | null {
  const texture = models?.find((m) => m.id === area.modelId)?.otherTextures?.find((t) => t.id === area.textureId);
  return texture?.areas?.find((a) => a.areaId === area.areaId)?.color ?? null;
}

/** The link's colour if the viewer shows that area now (the model on screen has it), else null. */
export function shownAreaColor(
  models: readonly ColoredAreaModel[] | undefined,
  shown: { modelId: string | null | undefined; areas: readonly { textureId: string; color: string }[] },
  area: AreaRef,
): string | null {
  if (area.modelId !== shown.modelId) return null;
  const color = areaColorOf(models, area);
  if (color === null) return null;
  const lower = color.toLowerCase();
  return shown.areas.some((a) => a.textureId === area.textureId && a.color.toLowerCase() === lower) ? color : null;
}
