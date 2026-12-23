import type { ViewerArea } from '../react/areas';
import type { ViewerModel, ViewerTexture } from '../scene/ViewerController';
import { parseAreasCsv } from './areasCsv';

/**
 * The fields of `Model` (`getModel`, `listModelsByIds`, docs/api/model.yaml) the viewer reads. Structural, so the
 * package needs no runtime dependency on `@mish/api-client`; a type test checks the generated `Model` fits.
 */
export interface ModelDetailTexture {
  id?: string;
  name?: string | null;
  /** File of the texture (`downloadModelFile`). */
  textureFileId?: string;
  /** Area CSV (FILE-010), only in the detail (R38). */
  csvContent?: string | null;
}

export interface ModelDetailInput {
  id?: string;
  name?: string | null;
  version?: number;
  /** Root of the file tree: the model file. */
  model?: { id: string } | null;
  /** The converted GLB (Meshopt, M2-12); null = load the original `model.id`. */
  viewerFileId?: string | null;
  mainTexture?: ModelDetailTexture | null;
  otherTextures?: readonly ModelDetailTexture[];
}

export interface ViewerModelInput {
  /** For `ModelViewer` `models`. */
  model: ViewerModel;
  /** Areas of the model's other textures (FILE-011), for `ModelViewer` `areas`. */
  areas: ViewerArea[];
  /** For `ModelViewer` `modelName`. */
  name: string | null;
}

export interface FromModelDetailOptions {
  /**
   * URL of a file of the model. Default `/api/models/{modelId}/files/{fileId}` (`downloadModelFile`, same origin); the
   * viewer sends the token as a header (R16), never in this URL.
   */
  fileUrl?: (modelId: string, fileId: string) => string;
}

export const defaultFileUrl = (modelId: string, fileId: string): string =>
  `/api/models/${encodeURIComponent(modelId)}/files/${encodeURIComponent(fileId)}`;

/**
 * `ModelDetail` (API) → what `ModelViewer` needs: the model file URL, main texture, other textures (area masks) and the
 * areas from their CSV. A model without an id or a model file cannot be shown: `null`, and the host shows "Model teď
 * není dostupný" (#50) like for a model missing from `listModelsByIds`.
 *
 * Textures are kept lossless as uploaded (R28): the area highlight reads their pixels.
 */
export function fromModelDetail(
  detail: ModelDetailInput | null | undefined,
  { fileUrl = defaultFileUrl }: FromModelDetailOptions = {},
): ViewerModelInput | null {
  const modelId = detail?.id;
  const fileId = detail?.model?.id ? (detail.viewerFileId ?? detail.model.id) : undefined;
  if (!detail || !modelId || !fileId) return null;

  const textures: ViewerTexture[] = [];
  const areas: ViewerArea[] = [];
  for (const texture of detail.otherTextures ?? []) {
    if (!texture.textureFileId) continue;
    const textureId = texture.id ?? texture.textureFileId;
    if (textures.some((t) => t.id === textureId)) continue;
    textures.push({ id: textureId, url: fileUrl(modelId, texture.textureFileId) });
    // FILE-011: areas come only from the other textures; the main texture has none (FILE-012).
    const named = texture.name ? { textureName: texture.name } : {};
    for (const row of parseAreasCsv(texture.csvContent))
      areas.push({ textureId, color: row.color, label: row.name, ...named });
  }

  const mainFileId = detail.mainTexture?.textureFileId;
  return {
    model: {
      id: modelId,
      url: fileUrl(modelId, fileId),
      version: detail.version ?? null,
      mainTextureUrl: mainFileId ? fileUrl(modelId, mainFileId) : null,
      textures,
    },
    areas,
    name: detail.name ?? null,
  };
}
