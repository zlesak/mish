// Presentation metadata of a model in `description` (MOD-017, model.yaml `ModelBase.description`): JSON
// `{"thumbnailDataUrl": "...", "background": {...}}`, or the old form, a bare thumbnail string. Without a background,
// with an invalid one, or when the encoded JSON would exceed MAX_DESCRIPTION_LENGTH, only the thumbnail is stored.

export const MAX_DESCRIPTION_LENGTH = 250_000;

export type ModelBackground =
  { readonly type: 'color'; readonly value: string } | { readonly type: 'image'; readonly fileId: string };

export interface ModelDescription {
  readonly thumbnailDataUrl: string | null;
  readonly background: ModelBackground | null;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;
const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function validBackground(value: unknown): ModelBackground | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v['type'] === 'color' && typeof v['value'] === 'string' && COLOR.test(v['value']))
    return { type: 'color', value: v['value'] };
  if (v['type'] === 'image' && typeof v['fileId'] === 'string' && FILE_ID.test(v['fileId']))
    return { type: 'image', fileId: v['fileId'] };
  return null;
}

export function encodeModelDescription(thumbnailDataUrl: string | null, background: unknown): string | null {
  const bg = validBackground(background);
  if (bg === null) return thumbnailDataUrl;
  const encoded = JSON.stringify({ thumbnailDataUrl, background: bg });
  return encoded.length > MAX_DESCRIPTION_LENGTH ? thumbnailDataUrl : encoded;
}

export function parseModelDescription(description: string | null | undefined): ModelDescription {
  if (description === null || description === undefined || description === '')
    return { thumbnailDataUrl: null, background: null };
  if (description.startsWith('{')) {
    try {
      const parsed = JSON.parse(description) as Record<string, unknown>;
      const thumb = parsed['thumbnailDataUrl'];
      return {
        thumbnailDataUrl: typeof thumb === 'string' ? thumb : null,
        background: validBackground(parsed['background']),
      };
    } catch {
      // Not JSON: an old plain thumbnail that happens to start with "{".
      return { thumbnailDataUrl: description, background: null };
    }
  }
  return { thumbnailDataUrl: description, background: null };
}
