import type { FocusRequest } from './areaMessages';
import type { RGB } from './types';

/** Request to the mask worker (the old `textureMaskWorker.js` message, typed). */
export interface MaskRequest {
  mainData: ArrayBuffer;
  maskData: ArrayBuffer;
  /** The selected area; `null` = nothing selected (only the `correct` outline, if any, is drawn). */
  maskColorRgb: RGB | null;
  width: number;
  height: number;
  /** 0–1, how strongly the area colour covers the main texture. */
  opacity?: number;
  /**
   * The correct area of a result (#40): outlined and hatched on top of the selection, so it can be told apart without
   * colour. Its mask pixels (`maskData` of its texture, same size as the main texture) and colour.
   */
  correct?: { maskData: ArrayBuffer; colorRgb: RGB } | null;
  /**
   * How the selection is drawn: `blend` (default) – the area colour over the main texture; `dim-others` (#251) – the
   * base is the areas texture itself (a quiz question), so the selected area stays as it is and every other pixel is
   * darkened by `opacity` (to at most a fifth of its brightness).
   */
  style?: 'blend' | 'dim-others';
  /**
   * Where the camera should look at the selected area (#268): the model's meshes and the view. The worker answers the
   * highlight first, then a second message with the focus (areaFocus.ts), so the highlight never waits for it.
   */
  focus?: FocusRequest | null;
}

/** The darkest `dim-others` makes a pixel outside the selected area (share of its brightness). */
export const MIN_DIM = 0.2;

export type MaskResponse = { mainData: ArrayBuffer } | { error: string };

/** Mask pixels within this distance per channel still belong to the area (the painted masks have noisy edges). */
export const COLOR_TOLERANCE = 8;
/** Mask pixels at or below this alpha are outside every area. */
export const ALPHA_THRESHOLD = 10;

export function colorMatch(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): boolean {
  return (
    Math.abs(r1 - r2) <= COLOR_TOLERANCE && Math.abs(g1 - g2) <= COLOR_TOLERANCE && Math.abs(b1 - b2) <= COLOR_TOLERANCE
  );
}

/** {@link colorMatch} of two `#rrggbb` colours (a picked texel and an area; the `#` optional). */
export function hexColorMatch(a: string, b: string): boolean {
  const x = Number.parseInt(a.replace('#', ''), 16);
  const y = Number.parseInt(b.replace('#', ''), 16);
  return colorMatch(x >> 16, (x >> 8) & 255, x & 255, y >> 16, (y >> 8) & 255, y & 255);
}

/**
 * Blends the area colour over the main texture wherever the mask has that colour (RGBA, row by row). Pure, so it runs
 * in the worker and in unit tests alike.
 */
export function applyMask({
  mainData,
  maskData,
  maskColorRgb,
  width,
  height,
  opacity = 0.5,
  correct = null,
  style = 'blend',
}: MaskRequest): Uint8ClampedArray<ArrayBuffer> {
  const src = new Uint8ClampedArray(mainData);
  const mask = new Uint8ClampedArray(maskData);
  const totalPixels = width * height;
  const out = new Uint8ClampedArray(totalPixels * 4);
  const { r, g, b } = maskColorRgb ?? { r: 0, g: 0, b: 0 };
  const dim = style === 'dim-others' && maskColorRgb !== null ? Math.max(MIN_DIM, 1 - opacity) : 1;

  for (let p = 0; p < totalPixels * 4; p += 4) {
    const inArea =
      maskColorRgb !== null &&
      (mask[p + 3] ?? 0) > ALPHA_THRESHOLD &&
      colorMatch(mask[p] ?? 0, mask[p + 1] ?? 0, mask[p + 2] ?? 0, r, g, b);
    // On the areas texture itself (`dim-others`) the blend of the area colour over its own pixels keeps them as they
    // are; only the rest is dimmed.
    if (inArea) {
      out[p] = Math.round((src[p] ?? 0) * (1 - opacity) + r * opacity);
      out[p + 1] = Math.round((src[p + 1] ?? 0) * (1 - opacity) + g * opacity);
      out[p + 2] = Math.round((src[p + 2] ?? 0) * (1 - opacity) + b * opacity);
      out[p + 3] = 255;
    } else {
      out[p] = Math.round((src[p] ?? 0) * dim);
      out[p + 1] = Math.round((src[p + 1] ?? 0) * dim);
      out[p + 2] = Math.round((src[p + 2] ?? 0) * dim);
      out[p + 3] = src[p + 3] ?? 0;
    }
  }
  if (correct) outlineArea(out, correct.maskData, correct.colorRgb, width, height);
  return out;
}

/**
 * Marks the correct area without relying on colour (#40): a dashed black-and-white outline along its border (visible
 * on any texture) and a light diagonal hatch inside. Border = a pixel of the area with a pixel outside it (or off the
 * texture) `ring` pixels away in one of eight directions; `ring` grows with the texture so the line stays visible.
 */
function outlineArea(out: Uint8ClampedArray, maskData: ArrayBuffer, color: RGB, width: number, height: number): void {
  const mask = new Uint8ClampedArray(maskData);
  const inside = new Uint8Array(width * height);
  for (let i = 0; i < inside.length; i++) {
    const p = i * 4;
    inside[i] =
      (mask[p + 3] ?? 0) > ALPHA_THRESHOLD &&
      colorMatch(mask[p] ?? 0, mask[p + 1] ?? 0, mask[p + 2] ?? 0, color.r, color.g, color.b)
        ? 1
        : 0;
  }
  const ring = Math.max(2, Math.round(Math.max(width, height) / 512));
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : (inside[y * width + x] ?? 0));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inside[y * width + x]) continue;
      const p = (y * width + x) * 4;
      const border =
        !at(x - ring, y) ||
        !at(x + ring, y) ||
        !at(x, y - ring) ||
        !at(x, y + ring) ||
        !at(x - ring, y - ring) ||
        !at(x + ring, y - ring) ||
        !at(x - ring, y + ring) ||
        !at(x + ring, y + ring);
      if (border) {
        const value = Math.floor((x + y) / (ring * 2)) % 2 === 0 ? 0 : 255;
        out[p] = out[p + 1] = out[p + 2] = value;
        out[p + 3] = 255;
      } else if (Math.floor((x + y) / (ring * 2)) % 2 === 0) {
        out[p] = Math.round((out[p] ?? 0) * 0.6);
        out[p + 1] = Math.round((out[p + 1] ?? 0) * 0.6);
        out[p + 2] = Math.round((out[p + 2] ?? 0) * 0.6);
      }
    }
  }
}

/** The worker's message handler, separate from `self` so it can be tested without a worker. */
export function handleMaskMessage(request: MaskRequest): { response: MaskResponse; transfer: Transferable[] } {
  try {
    const out = applyMask(request);
    return { response: { mainData: out.buffer }, transfer: [out.buffer] };
  } catch (err) {
    return { response: { error: err instanceof Error ? err.message : String(err) }, transfer: [] };
  }
}
