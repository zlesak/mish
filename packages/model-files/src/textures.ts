// Textures and areas of a stored model, computed once on upload and stored with the model (MOD-002): the main texture
// is the first MAIN_TEXTURE child of the model file (isPrimary), other textures are its OTHER_TEXTURE children in tree
// order, a texture's areas are the text of its first CSV_FILE child. Without textures both are empty (MOD-003);
// `hasTextures` follows from the files (MOD-005).
import { parseAreasCsv } from './csv.js';
import type { ModelFileNode } from './types.js';

export interface DerivedTexture {
  /** The texture's id: its stored file id (an area link names it as `textureId`). */
  readonly id: string;
  readonly name: string | null;
  readonly textureFileId: string;
  /** The stored model file's id (the tree root), not the model entity's id. */
  readonly modelId: string;
  readonly isPrimary: boolean;
  readonly csvContent: string | null;
}

export interface DerivedTextures {
  readonly mainTexture: DerivedTexture | null;
  readonly otherTextures: readonly DerivedTexture[];
  readonly hasTextures: boolean;
}

/** `csvText(fileId)` returns the stored CSV's text (read once during processing). */
export function deriveTextures(root: ModelFileNode, csvText: (fileId: string) => string | null): DerivedTextures {
  const texture = (node: ModelFileNode, isPrimary: boolean): DerivedTexture => {
    const csv = node.relatedFiles.find((c) => c.senseType === 'CSV_FILE');
    return {
      id: node.id,
      name: node.name,
      textureFileId: node.id,
      modelId: root.id,
      isPrimary,
      csvContent: csv === undefined ? null : csvText(csv.id),
    };
  };
  const main = root.relatedFiles.find((n) => n.senseType === 'MAIN_TEXTURE');
  const others = root.relatedFiles.filter((n) => n.senseType === 'OTHER_TEXTURE');
  const mainTexture = main === undefined ? null : texture(main, true);
  const otherTextures = others.map((n) => texture(n, false));
  return { mainTexture, otherTextures, hasTextures: mainTexture !== null || otherTextures.length > 0 };
}

/** MOD-015: all textures of a model, the main texture first, then the others in stored order. */
export function allTextures<T>(model: {
  readonly mainTexture?: T | null;
  readonly otherTextures?: readonly T[] | null;
}): T[] {
  return [...(model.mainTexture == null ? [] : [model.mainTexture]), ...(model.otherTextures ?? [])];
}

/**
 * FILE-011: areas a chapter may link to come from the OTHER textures only (the main texture carries the picture, not
 * areas): texture id → unique colours in CSV order. Invalid rows were refused on upload; here they are skipped.
 */
export function areasOf(model: {
  readonly otherTextures?: readonly { readonly id: string; readonly csvContent?: string | null }[] | null;
}): Record<string, string[]> {
  const areas: Record<string, string[]> = {};
  for (const t of model.otherTextures ?? []) {
    if (t.csvContent === null || t.csvContent === undefined) continue;
    areas[t.id] = [...new Set(parseAreasCsv(t.csvContent).areas.map((a) => a.color))];
  }
  return areas;
}

/** One area for a picker (FILE-011): texture, colour, name. */
export interface AreaOption {
  readonly modelId: string;
  readonly textureId: string;
  readonly color: string;
  readonly name: string;
}

/** FILE-011: area options over several models, each model (by id) once. */
export function areaOptions(
  models: readonly {
    readonly id: string;
    readonly otherTextures?: readonly { readonly id: string; readonly csvContent?: string | null }[] | null;
  }[],
): AreaOption[] {
  const seen = new Set<string>();
  const out: AreaOption[] = [];
  for (const m of models) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    for (const t of m.otherTextures ?? []) {
      if (t.csvContent == null) continue;
      for (const a of parseAreasCsv(t.csvContent).areas)
        out.push({ modelId: m.id, textureId: t.id, color: a.color, name: a.name });
    }
  }
  return out;
}
