// The #43 colour check off the main thread: decode a texture into pixels (bounded) and compare them with its areas
// CSV (@mish/model-files checkAreaColors). This file runs inside the worker (./areaColors.worker.ts); it must not
// import anything of the page (React, the API client).
import {
  checkAreaColors,
  MAX_COLOR_CHECK_SIDE,
  parseAreasCsv,
  type FileFinding,
  type RgbaImage,
} from '@mish/model-files';

export interface AreaColorRequest {
  readonly texture: Blob;
  readonly csvText: string;
  /** From the texture's header (checks.ts imageDimensions). */
  readonly width: number;
  readonly height: number;
}

export type AreaColorResponse = { findings: FileFinding[] } | { error: string };

/** The decoded size: at most MAX_COLOR_CHECK_SIDE on the longer side, aspect kept (a 4096² mask stays as it is). */
export function decodeSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_COLOR_CHECK_SIDE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export interface Decoder {
  decode(texture: Blob, size: { width: number; height: number }): Promise<RgbaImage>;
}

/**
 * The browser's decoder: `createImageBitmap` scales while decoding with nearest neighbour ('pixelated'), so no blend
 * colours appear and a larger texture never lives in memory at full size; the pixels come from an OffscreenCanvas
 * without smoothing. Colour management as the browser's default, the same as the viewer, which draws the mask from
 * an <img>: "present" must mean "the viewer highlights it", also for a mask with an embedded colour profile.
 */
export const browserDecoder: Decoder = {
  async decode(texture, size) {
    const bitmap = await createImageBitmap(texture, {
      resizeWidth: size.width,
      resizeHeight: size.height,
      resizeQuality: 'pixelated',
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'default',
    });
    try {
      const canvas = new OffscreenCanvas(size.width, size.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('no 2d context');
      context.imageSmoothingEnabled = false;
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      return context.getImageData(0, 0, size.width, size.height);
    } finally {
      bitmap.close();
    }
  },
};

/** One check: never throws, an undecodable texture is an error answer (the form then shows no colour warnings). */
export async function handleAreaColorRequest(
  request: AreaColorRequest,
  decoder: Decoder = browserDecoder,
): Promise<AreaColorResponse> {
  try {
    const { areas, errors } = parseAreasCsv(request.csvText);
    if (errors.length > 0 || areas.length === 0) return { findings: [] };
    const image = await decoder.decode(request.texture, decodeSize(request.width, request.height));
    return { findings: checkAreaColors(image, areas) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
