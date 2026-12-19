import { visibleAreas, type AreaIdResult } from './AreaIdPass';
import type { Outline } from './calloutLayout';

/**
 * The model's outline on the canvas (#454), from the coverage mask of the area-ID pass at rest (#453): whatever pixel
 * of the pass shows the model, any area or none. Part of the callouts' on-demand chunk (calloutRuntime.ts).
 *
 * `mask` holds one byte per pixel (non-zero = the model), rows from the top, `width` × `height` pixels of `scaleX` ×
 * `scaleY` CSS px each. The extent of the model per row and per column answers the one question the layout asks of each
 * place it tries: how far does the model reach across these rows (columns)?
 */
export function maskOutline(
  mask: ArrayLike<number>,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
): Outline {
  // Per row the first and last covered column, per column the first and last covered row (-1: none).
  const rowFirst = new Int32Array(height).fill(-1);
  const rowLast = new Int32Array(height).fill(-1);
  const colFirst = new Int32Array(width).fill(-1);
  const colLast = new Int32Array(width).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (rowFirst[y] === -1) rowFirst[y] = x;
      rowLast[y] = x;
      if (colFirst[x] === -1) colFirst[x] = y;
      colLast[x] = y;
    }
  }
  // CSS px → the range of mask pixels a span touches, clamped to the mask (empty: first > last).
  const span = (from: number, to: number, scale: number, size: number): [number, number] => [
    Math.max(0, Math.floor(from / scale)),
    Math.min(size - 1, Math.ceil(to / scale) - 1),
  ];
  const extent = (
    from: number,
    to: number,
    scale: number,
    size: number,
    first: Int32Array,
    last: Int32Array,
    across: number,
  ): [number, number] | null => {
    const [a, b] = span(from, to, scale, size);
    let low = Number.POSITIVE_INFINITY;
    let high = -1;
    for (let i = a; i <= b; i++) {
      if (first[i]! < 0) continue;
      low = Math.min(low, first[i]!);
      high = Math.max(high, last[i]!);
    }
    return high < 0 ? null : [low * across, (high + 1) * across];
  };
  return {
    rows: (top, bottom) => extent(top, bottom, scaleY, height, rowFirst, rowLast, scaleX),
    cols: (left, right) => extent(left, right, scaleX, width, colFirst, colLast, scaleY),
  };
}

/** The outline of the model in a pass's result: every pixel of its image that is not the background. */
export function outlineOf(result: AreaIdResult): Outline | null {
  const image = result.layers[0]?.image;
  if (!image) return null;
  return maskOutline(
    image.ids,
    image.width,
    image.height,
    result.cssWidth / image.width,
    result.cssHeight / image.height,
  );
}

/**
 * {@link visibleAreas} of a pass with the model's outline in that view (`outline`, #454): what the scene answers the
 * tracker at rest (CalloutSource.visible), which passes the outline on to the layout with the frame.
 */
export function visibleAreasWithOutline(
  result: AreaIdResult,
  minRadius?: number,
  keep: string | null = null,
): ReturnType<typeof visibleAreas> & { outline: Outline | null } {
  return Object.assign(visibleAreas(result, minRadius, keep), { outline: outlineOf(result) });
}
