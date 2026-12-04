/**
 * Area callouts (#286): the pure decisions – no `three`, no DOM, so they are unit-tested and could run anywhere.
 *
 * - {@link pickCallouts}: which areas get a callout – at most {@link CALLOUT_LIMIT}, the selected one first (if it is
 *   visible), then the areas with the largest surface (MOD-025).
 * - {@link facesCamera}: an area turned away from the camera has no callout (MOD-025).
 * - {@link layoutCallouts}: where the labels go – two columns at the left and right edge of the canvas, each label
 *   at the height of its anchor, pushed apart so they keep a gap, never outside the canvas.
 */

export type Vec3 = readonly [number, number, number];

/** Most callouts at once; the selected area has priority, then the largest areas (MOD-025). */
export const CALLOUT_LIMIT = 12;
/** An area whose normal · direction to the camera is not above this is turned away (nearly edge-on or behind). */
export const MIN_FACING = 0.1;
/**
 * Defaults of the gap between two labels (and between the two columns) and of the margin between a label and the canvas
 * edge, in CSS pixels. The layer passes the sizes of the design tokens instead (`--mish-space-*`).
 */
export const LABEL_GAP = 6;
export const LABEL_MARGIN = 8;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Cosine of the angle between the surface normal and the direction to the camera (any length). `0` for none. */
export function facing(normal: Vec3, toCamera: Vec3): number {
  const length = Math.hypot(toCamera[0], toCamera[1], toCamera[2]);
  const normalLength = Math.hypot(normal[0], normal[1], normal[2]);
  if (length === 0 || normalLength === 0) return 0;
  return dot(normal, toCamera) / (length * normalLength);
}

/** The area's surface faces the camera (more than {@link MIN_FACING}). */
export const facesCamera = (normal: Vec3, toCamera: Vec3, min = MIN_FACING): boolean => facing(normal, toCamera) > min;

export interface CalloutCandidate {
  key: string;
  /** Surface of the area on the model (any consistent unit): the larger, the sooner it gets a callout. */
  surface: number;
}

/**
 * The keys that get a callout, in priority order: the selected area (when it is among the candidates), then the
 * others by surface, largest first (ties keep the candidates' order); at most `limit`.
 */
export function pickCallouts(
  candidates: readonly CalloutCandidate[],
  selectedKey: string | null,
  limit = CALLOUT_LIMIT,
): string[] {
  const ordered = candidates
    .map((candidate, order) => ({ candidate, order }))
    .sort((a, b) => b.candidate.surface - a.candidate.surface || a.order - b.order)
    .map(({ candidate }) => candidate.key);
  if (selectedKey !== null && ordered.includes(selectedKey)) {
    ordered.splice(ordered.indexOf(selectedKey), 1);
    ordered.unshift(selectedKey);
  }
  return ordered.slice(0, Math.max(0, limit));
}

/** One label to place: the anchor in canvas pixels and the label's own size. */
export interface LayoutItem {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedCallout {
  key: string;
  side: 'left' | 'right';
  /** The dot on the model. */
  anchor: { x: number; y: number };
  /** The label's box. */
  box: { x: number; y: number; width: number; height: number };
  /** Where the leader line meets the label: the middle of the edge facing the model. */
  end: { x: number; y: number };
}

export interface LayoutOptions {
  gap?: number;
  margin?: number;
}

/** Tops of the labels of one column, or `null` when they do not fit the canvas height. */
function placeColumn(
  entries: readonly { item: LayoutItem; height: number }[],
  height: number,
  gap: number,
  margin: number,
): number[] | null {
  const sorted = entries.map((entry, i) => ({ entry, i })).sort((a, b) => a.entry.item.y - b.entry.item.y || a.i - b.i);
  const top = margin;
  const bottom = height - margin;
  const tops = sorted.map(({ entry }) => {
    const wanted = entry.item.y - entry.height / 2;
    return Math.min(Math.max(wanted, top), Math.max(top, bottom - entry.height));
  });
  // Push down what overlaps the label above, then push up what the bottom edge would cut off.
  for (let i = 1; i < tops.length; i++) {
    tops[i] = Math.max(tops[i]!, tops[i - 1]! + sorted[i - 1]!.entry.height + gap);
  }
  const last = tops.length - 1;
  if (last >= 0 && tops[last]! + sorted[last]!.entry.height > bottom) {
    tops[last] = bottom - sorted[last]!.entry.height;
    for (let i = last - 1; i >= 0; i--) {
      tops[i] = Math.min(tops[i]!, tops[i + 1]! - gap - sorted[i]!.entry.height);
    }
  }
  if (tops.length && tops[0]! < top - 1e-9) return null;
  const result = new Array<number>(entries.length);
  sorted.forEach(({ i }, rank) => {
    result[i] = tops[rank]!;
  });
  return result;
}

/**
 * Places the labels. `items` come in priority order (the selected area, then the largest): when a column cannot hold
 * all of its labels in the canvas height, the one of the lowest priority is dropped, so there is never an overlap and
 * never a label outside the canvas. A label is at most as wide as half the canvas less the gap (the layer cuts a longer
 * text short), so the two columns never overlap. A label goes to the left column when its anchor is left of the canvas centre,
 * else to the right one. The result keeps the input order.
 */
export function layoutCallouts(
  items: readonly LayoutItem[],
  canvas: { width: number; height: number },
  options: LayoutOptions = {},
): PlacedCallout[] {
  const gap = options.gap ?? LABEL_GAP;
  const margin = options.margin ?? LABEL_MARGIN;
  // A label never grows past its own half of the canvas (less the gap between the columns), so the columns cannot meet.
  const maxWidth = Math.max(0, (canvas.width - 2 * margin - gap) / 2);
  const sides = { left: [] as number[], right: [] as number[] };
  items.forEach((item, i) => sides[item.x < canvas.width / 2 ? 'left' : 'right'].push(i));

  const tops = new Map<number, number>();
  for (const side of ['left', 'right'] as const) {
    let members = sides[side];
    while (members.length) {
      const entries = members.map((i) => ({ item: items[i]!, height: items[i]!.height }));
      const placed = placeColumn(entries, canvas.height, gap, margin);
      if (placed) {
        members.forEach((i, k) => tops.set(i, placed[k]!));
        break;
      }
      // The last member is the one of the lowest priority (indices ascend with the input order).
      members = members.slice(0, -1);
    }
  }

  const out: PlacedCallout[] = [];
  items.forEach((item, i) => {
    const top = tops.get(i);
    if (top === undefined) return;
    const side = item.x < canvas.width / 2 ? 'left' : 'right';
    const width = Math.min(item.width, maxWidth);
    const x = side === 'left' ? margin : Math.max(margin, canvas.width - margin - width);
    out.push({
      key: item.key,
      side,
      anchor: { x: item.x, y: item.y },
      box: { x, y: top, width, height: item.height },
      end: { x: side === 'left' ? x + width : x, y: top + item.height / 2 },
    });
  });
  return out;
}
