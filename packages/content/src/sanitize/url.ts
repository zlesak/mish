// URL and attribute checks shared by the sanitizer, the schema and the renderer (one whitelist, PLAN M2 §5).
import type { AreaRef } from '../types.js';
import { isExternalHref, LINK_BASE, MAX_HREF_LENGTH, safeHref } from '../links.js';
import { CANONICAL_SVG_PREFIX, MAX_SVG_BYTES } from './svg-limits.js';

export { isExternalHref, LINK_BASE, MAX_HREF_LENGTH, safeHref };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Area reference from the attributes of an area link, or `null` when any part is missing or malformed. */
export function areaRef(modelId: string | undefined, textureId: string | undefined, areaId: string | undefined) {
  if (!modelId || !textureId || !areaId) return null;
  const ref: AreaRef = { modelId: modelId.trim(), textureId: textureId.trim(), areaId: areaId.trim() };
  return ID.test(ref.modelId) && ID.test(ref.textureId) && ID.test(ref.areaId) ? ref : null;
}

/** Largest image inside a chapter document (decoded bytes). The largest image of the old documentation is 1.6 MB. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/**
 * PNG, JPEG, WebP and GIF (D3, M2-11) by magic bytes; SVG (CH-027, D2) here only by size and canonical prefix (the
 * server's schema adds the whitelist check `checkSvgDataUrl`, DEVCR-M2-11 F7), at most MAX_SVG_BYTES, so a saved SVG
 * is always one the whitelist wrote. Images are only ever shown through <img>.
 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'] as const;
const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/]*={0,2})$/;
const ALLOWED_TYPE_PREFIX = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,]/;

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

/** Whether the decoded start of the image matches its declared type (magic bytes, not the declared type alone). */
function matchesType(type: string, head: Uint8Array): boolean {
  switch (type) {
    case 'image/png':
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case 'image/webp':
      return startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8);
    case 'image/gif':
      // GIF87a / GIF89a
      return startsWith(head, [0x47, 0x49, 0x46, 0x38]) && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61;
    default:
      return false;
  }
}

export type ImageUrlProblem = 'not-data-url' | 'type' | 'format' | 'too-large' | 'content-mismatch' | 'unsafe-svg';

/** Decoded bytes of a base64 string (atob: the same in the browser and in Node). */
function decodeBase64(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/**
 * The browser's SVG check (DEVCR-M2-11 F7): the size cap and the canonical prefix only. The whitelist itself
 * (`checkSvgDataUrl`, @mish/content/schema) runs on the server for every save and import, and an image is only ever
 * shown through <img>, where a browser runs no script and loads nothing; so the reader's route needs no XML parser.
 */
function checkSvgPrefix(base64: string): ImageUrlProblem | null {
  const head = atob(base64.slice(0, 4 * Math.ceil(CANONICAL_SVG_PREFIX.length / 3)));
  return head.startsWith(CANONICAL_SVG_PREFIX) ? null : 'unsafe-svg';
}

/** Checks an image source: a base64 data URL of PNG, JPEG or WebP within the size limit whose bytes match the type. */
export function checkImageDataUrl(url: string): ImageUrlProblem | null {
  // The length check comes first so an oversized string never reaches the regular expression.
  const maxLength = 'data:image/jpeg;base64,'.length + Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
  if (url.length > maxLength) return 'too-large';
  const match = DATA_URL.exec(url);
  if (!match) {
    // An allowed type written another way (parameters, whitespace in the base64) is a format problem (DEVCR NIT-3).
    if (ALLOWED_TYPE_PREFIX.test(url)) return 'format';
    return /^data:image\/[^;,]*[;,]/i.test(url) ? 'type' : 'not-data-url';
  }
  const [, type, base64] = match as unknown as [string, string, string];
  if (base64.length % 4 !== 0 || base64.length === 0) return 'not-data-url';
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const bytes = (base64.length / 4) * 3 - padding;
  if (bytes > MAX_IMAGE_BYTES) return 'too-large';
  if (type === 'image/svg+xml') return bytes > MAX_SVG_BYTES ? 'too-large' : checkSvgPrefix(base64);
  const head = decodeBase64(base64.slice(0, 16));
  return matchesType(type, head) ? null : 'content-mismatch';
}

export const isAllowedImageUrl = (url: string): boolean => checkImageDataUrl(url) === null;
