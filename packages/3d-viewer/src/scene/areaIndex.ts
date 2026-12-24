import { ALPHA_THRESHOLD, colorMatch } from './textureMask';
import type { RGB } from './types';

/** Which area a pixel of an areas mask belongs to, and the area-index image of a whole mask (#453). */

/** One area to find an anchor for: the caller's key and the colour of the area in the mask. */
export interface AnchorArea {
  key: string;
  color: RGB;
}

/** RGBA pixels of a mask texture, row by row from the top. */
export interface MaskPixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export function areaOfPixel(
  data: Uint8ClampedArray,
  p: number,
  areas: readonly AnchorArea[],
  byColour: Map<number, number>,
): number {
  if ((data[p + 3] ?? 0) <= ALPHA_THRESHOLD) return -1;
  const r = data[p] ?? 0;
  const g = data[p + 1] ?? 0;
  const b = data[p + 2] ?? 0;
  const key = (r << 16) | (g << 8) | b;
  let found = byColour.get(key);
  if (found === undefined) {
    found = areas.findIndex((area) => colorMatch(r, g, b, area.color.r, area.color.g, area.color.b));
    byColour.set(key, found);
  }
  return found;
}

/**
 * The area-index image of one texture (#453), built once in the worker next to the anchors: per pixel of the areas mask
 * the number of its area – the index into `areas` plus one, `0` for no area – with the colour tolerance and alpha
 * threshold of the highlight. Rows from the top, as the mask. One byte per pixel when there are fewer than 255 areas,
 * else two (little-endian). The viewer uploads it as a texture for the area-ID pass (AreaIdPass).
 */
export interface AreaIndexImage {
  data: Uint8Array;
  width: number;
  height: number;
  /** Bytes per pixel. */
  channels: 1 | 2;
  /** `keys[i]` is the area of number `i + 1`. */
  keys: string[];
}

/**
 * The largest side of an area-index image the worker hands out (#453): a bigger mask is scaled down to it (nearest
 * texel), which bounds the cached images (at most 16 MB, 32 MB with 255+ areas). What a texel this size loses is far
 * below the 4 px the pass needs to show a label.
 */
export const MAX_AREA_INDEX_SIDE = 4096;

/**
 * The index scaled down (nearest texel) so that neither side exceeds `max`, the GPU's largest texture: three does not
 * scale a DataTexture, and one the GPU refuses samples as 0 – every pixel would be "no area" and every label hidden.
 */
export function fitAreaIndex(index: AreaIndexImage, max: number): AreaIndexImage {
  if (!(max > 0) || (index.width <= max && index.height <= max)) return index;
  const scale = max / Math.max(index.width, index.height);
  const width = Math.max(1, Math.floor(index.width * scale));
  const height = Math.max(1, Math.floor(index.height * scale));
  const c = index.channels;
  const data = new Uint8Array(width * height * c);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(index.height - 1, Math.floor(((y + 0.5) / height) * index.height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(index.width - 1, Math.floor(((x + 0.5) / width) * index.width));
      for (let k = 0; k < c; k++) data[(y * width + x) * c + k] = index.data[(sy * index.width + sx) * c + k]!;
    }
  }
  return { ...index, data, width, height };
}

/**
 * The area-index image of a mask (see {@link AreaIndexImage}), at most {@link MAX_AREA_INDEX_SIDE} on a side: a bigger
 * mask is read at the nearest pixel of each texel, so the full-size image is never made.
 */
export function buildAreaIndex(pixels: MaskPixels, areas: readonly AnchorArea[]): AreaIndexImage {
  const { data } = pixels;
  const scale = Math.min(1, MAX_AREA_INDEX_SIDE / Math.max(pixels.width, pixels.height));
  const width = Math.max(1, Math.floor(pixels.width * scale));
  const height = Math.max(1, Math.floor(pixels.height * scale));
  const channels = areas.length < 255 ? 1 : 2;
  const out = new Uint8Array(width * height * channels);
  const byColour = new Map<number, number>();
  for (let y = 0; y < height; y++) {
    const sy = scale === 1 ? y : Math.min(pixels.height - 1, Math.floor(((y + 0.5) / height) * pixels.height));
    for (let x = 0; x < width; x++) {
      const sx = scale === 1 ? x : Math.min(pixels.width - 1, Math.floor(((x + 0.5) / width) * pixels.width));
      const id = areaOfPixel(data, (sy * pixels.width + sx) * 4, areas, byColour) + 1;
      const i = y * width + x;
      if (channels === 1) out[i] = id;
      else {
        out[i * 2] = id & 255;
        out[i * 2 + 1] = id >> 8;
      }
    }
  }
  return { data: out, width, height, channels, keys: areas.map((area) => area.key) };
}
