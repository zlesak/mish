// Textures and areas of a stored model, computed once on upload and stored with the model (MOD-002): the main texture
// is the first MAIN_TEXTURE child of the model file (isPrimary), other textures are its OTHER_TEXTURE children in tree
// order, a texture's areas are the text of its first CSV_FILE child. Without textures both are empty (MOD-003);
// `hasTextures` follows from the files (MOD-005).
import { parseAreasCsv, type Area } from './csv.js';
import type { ModelFileNode } from './types.js';

/** An area of a texture with its stable id (model.yaml `TextureArea`, MOD-030). */
export interface TextureArea {
  /** Server-assigned, kept across replacements when the area pairs (match.ts). */
  readonly areaId: string;
  /** `#rrggbb`, lower case. */
  readonly color: string;
  readonly name: string;
}

export interface DerivedTexture {
  /** The texture's stable id (MOD-029): server-assigned, kept across replacements; not its file id. */
  readonly id: string;
  readonly name: string | null;
  readonly textureFileId: string;
  /**
   * The uploaded file's name (server only, not in the contract): what a replacement pairs the texture by after the
   * kept file (MOD-030); the label (`name`) the teacher may edit is only a fallback.
   */
  readonly fileName?: string | null;
  /** The stored model file's id (the tree root), not the model entity's id. */
  readonly modelId: string;
  readonly isPrimary: boolean;
  readonly csvContent: string | null;
  /** The areas of `csvContent` with their stable ids, one per colour (csvAreas). */
  readonly areas: readonly TextureArea[];
}

export interface DerivedTextures {
  readonly mainTexture: DerivedTexture | null;
  readonly otherTextures: readonly DerivedTexture[];
  readonly hasTextures: boolean;
}

/** A texture of a tree before ids are given (relinkTextures in match.ts gives them). */
export type TextureDraft = Omit<DerivedTexture, 'id' | 'areas'> & {
  readonly areas: readonly Area[];
  /** The current texture file this one stands in for (`replacesUploadId`). */
  readonly replacesFileId?: string;
};

export interface TextureDrafts {
  readonly mainTexture: TextureDraft | null;
  readonly otherTextures: readonly TextureDraft[];
  readonly hasTextures: boolean;
}

/**
 * The areas of a CSV, one per colour (the first row of a colour wins: the mask tells areas apart by colour only).
 * Invalid rows were refused on upload; here they are skipped. `null` = no CSV = no areas.
 */
export function csvAreas(csv: string | null | undefined): Area[] {
  if (csv === null || csv === undefined) return [];
  const seen = new Set<string>();
  return parseAreasCsv(csv).areas.filter((a) => !seen.has(a.color) && (seen.add(a.color), true));
}

/**
 * `csvText(fileId)` returns the stored CSV's text (read once during processing); `fileName(fileId)` the uploaded file's
 * name, for pairing (MOD-030); `replaced` what each new file stands in for (replacedFiles).
 */
export function draftTextures(
  root: ModelFileNode,
  csvText: (fileId: string) => string | null,
  fileName: (fileId: string) => string | null = () => null,
  replaced: ReadonlyMap<string, string> = new Map(),
): TextureDrafts {
  const texture = (node: ModelFileNode, isPrimary: boolean): TextureDraft => {
    const csv = node.relatedFiles.find((c) => c.senseType === 'CSV_FILE');
    const csvContent = csv === undefined ? null : csvText(csv.id);
    const file = fileName(node.id);
    const replaces = replaced.get(node.id);
    return {
      name: node.name,
      textureFileId: node.id,
      ...(file === null ? {} : { fileName: file }),
      modelId: root.id,
      isPrimary,
      csvContent,
      areas: csvAreas(csvContent),
      ...(replaces === undefined ? {} : { replacesFileId: replaces }),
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
 * FILE-011: areas a chapter or a question may point at come from the OTHER textures only (the main texture carries the
 * picture, not areas): texture id → its areas with their stable ids, in CSV order (model.yaml `Texture.areas`).
 */
export function areasOf(model: {
  readonly otherTextures?: readonly { readonly id: string; readonly areas?: readonly TextureArea[] | null }[] | null;
}): Record<string, TextureArea[]> {
  const areas: Record<string, TextureArea[]> = {};
  for (const t of model.otherTextures ?? [])
    areas[t.id] = (t.areas ?? []).map((a) => ({ areaId: a.areaId, color: a.color, name: a.name }));
  return areas;
}

/** One area for a picker (FILE-011): texture, stable area id, colour, name. */
export interface AreaOption {
  readonly modelId: string;
  readonly textureId: string;
  readonly areaId: string;
  readonly color: string;
  readonly name: string;
}

/** FILE-011: area options over several models, each model (by id) once. */
export function areaOptions(
  models: readonly {
    readonly id: string;
    readonly otherTextures?: readonly { readonly id: string; readonly areas?: readonly TextureArea[] | null }[] | null;
  }[],
): AreaOption[] {
  const seen = new Set<string>();
  const out: AreaOption[] = [];
  for (const m of models) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    for (const t of m.otherTextures ?? [])
      for (const a of t.areas ?? [])
        out.push({ modelId: m.id, textureId: t.id, areaId: a.areaId, color: a.color, name: a.name });
  }
  return out;
}
