// What the MOD-019 / MOD-032 impact dialog shows (ADR 0009 R88, PV-7), as pure functions over the preview
// (`previewModelImpact`), the model detail and the proposed tree, so the rules have unit tests; ImpactDialog renders.
import type { AreaMapping, Model, ModelImpact } from '@mish/api-client/models';
import type { InputFileDesc } from '@mish/model-files';
import type { StoredFileNode } from './files';

type Relinked = ModelImpact['relinked'][number];

/** An area relinked only because its texture got a new file (NIT-3): every file replacement lists every kept area. */
const textureOnly = (r: Relinked) => r.changes.every((c) => c === 'texture');

/**
 * The dialog opens when the replacement breaks a question or link, removes an area, or relinks an area by more than a
 * new texture file (S5: an automatic relink must never be silent). A new file of the same texture alone saves straight
 * away.
 */
export const needsDialog = (impact: ModelImpact) =>
  impact.quizzes.length > 0 ||
  impact.chapters.length > 0 ||
  impact.removed.length > 0 ||
  impact.relinked.some((r) => !textureOnly(r));

/** The relinked areas worth a row (a colour or name change) and how many changed their texture file only (NIT-3). */
export function splitRelinked(relinked: ModelImpact['relinked']): { shown: Relinked[]; textureOnly: number } {
  const shown = relinked.filter((r) => !textureOnly(r));
  return { shown, textureOnly: relinked.length - shown.length };
}

/** The current name of an area and of its texture, from the model detail (the preview carries ids only). */
export function areaNames(
  model: Pick<Model, 'mainTexture' | 'otherTextures'> | undefined,
  textureId: string,
  areaId: string,
): { area: string | null; texture: string | null } {
  const textures = [...(model?.mainTexture ? [model.mainTexture] : []), ...(model?.otherTextures ?? [])];
  const texture = textures.find((t) => t.id === textureId);
  return {
    area: texture?.areas?.find((a) => a.areaId === areaId)?.name || null,
    texture: texture?.name || null,
  };
}

/** The new areas of the same texture a removed area may be assigned to (MOD-031: a target is a colour in the new CSV). */
export const targetsOf = (impact: ModelImpact, textureId: string) =>
  impact.added.filter((a) => a.textureId === textureId);

/** The teacher's choices (removed area id → target colour, '' = not assigned) as `areaMapping`. */
export const toAreaMapping = (choices: Readonly<Record<string, string>>): AreaMapping[] =>
  Object.entries(choices)
    .filter(([, color]) => color !== '')
    .map(([fromAreaId, toColor]) => ({ fromAreaId, toColor }));

const mainNode = <T extends { fileSenseType?: string; senseType?: string }>(nodes: readonly T[] | undefined) =>
  nodes?.find((n) => (n.fileSenseType ?? n.senseType) === 'MAIN_TEXTURE');

/**
 * DEVCR-PV-6 MINOR-3: the main texture pairs with the main one whatever the file, so a stored other texture the teacher
 * makes the main one loses its id and its areas' questions and links break. True when the proposed main texture is such
 * a stored file. Compared by the stored file id only (DEVCR-PV-7 NIT-1): a fresh file that is merely labelled like
 * another texture takes nothing from it.
 */
export function promotesOtherTexture(tree: InputFileDesc | null, stored: StoredFileNode | null | undefined): boolean {
  const next = mainNode(tree?.relatedFiles);
  if (!next) return false;
  return (stored?.relatedFiles ?? []).some((n) => n.senseType === 'OTHER_TEXTURE' && n.id === next.uploadId);
}
