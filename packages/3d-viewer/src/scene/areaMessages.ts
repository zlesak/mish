import { computeAreaAnchors, type AreaAnchor } from './areaAnchors';
import {
  areaMaskFromPixels,
  computeAreaFocus,
  prepareModel,
  type AreaFocus,
  type AreaMask,
  type FocusView,
} from './areaFocus';
import { buildAreaIndex, type AnchorArea, type AreaIndexImage } from './areaIndex';
import type { MaskRequest } from './textureMask';
import type { RGB } from './types';
import type { UvSampling } from './uvSampling';
import type { FocusMesh } from './worldMesh';

/** The mask worker's messages for the camera focus and the callout anchors, and their handlers. */

/** The worker's anchors request (#286): one texture's areas, the model's meshes and the mask pixels. */
export interface AnchorsRequest {
  kind: 'anchors';
  meshes: FocusMesh[];
  sampling: UvSampling;
  areas: AnchorArea[];
  /** RGBA of the mask texture. */
  maskData: ArrayBuffer;
  width: number;
  height: number;
}

/**
 * The answer carries the meshes back: the request transfers their buffers (no copy of a large model), the main thread
 * gets them back with the answer and keeps them for the next request. `areaIndex` is the texture's area-index image
 * (#453), transferred too.
 */
export type AnchorsResponse =
  | { anchors: AreaAnchor[]; areaIndex: AreaIndexImage; meshes: FocusMesh[] }
  | { anchorsError: string; meshes: FocusMesh[] };

export const isAnchorsRequest = (message: unknown): message is AnchorsRequest =>
  typeof message === 'object' && message !== null && (message as { kind?: unknown }).kind === 'anchors';

/** The worker's anchors handler, separate from `self` so it can be tested without a worker. */
export function handleAnchorsMessage(request: AnchorsRequest): AnchorsResponse {
  const meshes = request.meshes;
  try {
    const pixels = { data: new Uint8ClampedArray(request.maskData), width: request.width, height: request.height };
    return {
      anchors: computeAreaAnchors({ meshes, pixels, sampling: request.sampling, areas: request.areas }),
      areaIndex: buildAreaIndex(pixels, request.areas),
      meshes,
    };
  } catch (err) {
    return { anchorsError: err instanceof Error ? err.message : String(err), meshes };
  }
}

/** What the worker needs besides the mask request to compute a focus. */
export interface FocusRequest {
  meshes: FocusMesh[];
  sampling: UvSampling;
  view: FocusView;
}

/** The worker's second answer to a highlight with a focus request. */
export type FocusResponse =
  | {
      focus: AreaFocus | null;
      correctFocus?: AreaFocus | null;
      /** A result with both areas: one view of the correct and the chosen one. */
      bothFocus?: AreaFocus | null;
    }
  | { focusError: string };

/** The worker's focus handler, separate from `self` so it can be tested without a worker. */
export function handleFocusMessage(request: MaskRequest): FocusResponse {
  try {
    const { focus, maskData, maskColorRgb, correct, width, height } = request;
    if (!focus) return { focus: null };
    const model = prepareModel(focus.meshes);
    const maskOf = (data: ArrayBuffer, color: RGB) =>
      areaMaskFromPixels(new Uint8ClampedArray(data), width, height, color);
    const of = (mask: AreaMask, also?: AreaMask) =>
      computeAreaFocus({ meshes: focus.meshes, mask, sampling: focus.sampling, view: focus.view, also, model });
    const chosen = maskColorRgb ? maskOf(maskData, maskColorRgb) : null;
    const right = correct ? maskOf(correct.maskData, correct.colorRgb) : null;
    return {
      focus: chosen ? of(chosen) : null,
      ...(right ? { correctFocus: of(right) } : {}),
      ...(right && chosen ? { bothFocus: of(right, chosen) } : {}),
    };
  } catch (err) {
    return { focusError: err instanceof Error ? err.message : String(err) };
  }
}
