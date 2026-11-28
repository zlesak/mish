import type { RGB } from './types';

/** Request to the mask worker (the old `textureMaskWorker.js` message, typed). */
export interface MaskRequest {
  mainData: ArrayBuffer;
  maskData: ArrayBuffer;
  maskColorRgb: RGB;
  width: number;
  height: number;
  /** 0–1, how strongly the area colour covers the main texture. */
  opacity?: number;
}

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
}: MaskRequest): Uint8ClampedArray<ArrayBuffer> {
  const src = new Uint8ClampedArray(mainData);
  const mask = new Uint8ClampedArray(maskData);
  const totalPixels = width * height;
  const out = new Uint8ClampedArray(totalPixels * 4);
  const { r, g, b } = maskColorRgb;

  for (let p = 0; p < totalPixels * 4; p += 4) {
    const inArea =
      (mask[p + 3] ?? 0) > ALPHA_THRESHOLD && colorMatch(mask[p] ?? 0, mask[p + 1] ?? 0, mask[p + 2] ?? 0, r, g, b);
    if (inArea) {
      out[p] = Math.round((src[p] ?? 0) * (1 - opacity) + r * opacity);
      out[p + 1] = Math.round((src[p + 1] ?? 0) * (1 - opacity) + g * opacity);
      out[p + 2] = Math.round((src[p + 2] ?? 0) * (1 - opacity) + b * opacity);
      out[p + 3] = 255;
    } else {
      out[p] = src[p] ?? 0;
      out[p + 1] = src[p + 1] ?? 0;
      out[p + 2] = src[p + 2] ?? 0;
      out[p + 3] = src[p + 3] ?? 0;
    }
  }
  return out;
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
