/**
 * Area callouts (#286): the pure decisions – no `three`, no DOM, so they are unit-tested and could run anywhere.
 *
 * - {@link pickCallouts}: which areas get a callout – at most {@link CALLOUT_LIMIT}, the selected one first (if it is
 *   visible), then the areas with the largest surface (MOD-025).
 * - {@link facesCamera}: an area turned away from the camera has no callout (MOD-025).
 * - {@link layoutCallouts}: where the chips go (#302, as on the landing page's stage): a short vertical line from the
 *   point on the model, the chip right at its end – above the point or below it, to the right or to the left of it –
 *   chosen so no two chips overlap, none covers another point or line, and every chip stays inside the canvas. Chips keep
 *   clear of the stage's chrome over the canvas (the rail, the view cube, the camera panel – `obstacles`) where they can
 *   (#451).
 */

export type Vec3 = readonly [number, number, number];

/** Most callouts at once; the selected area has priority, then the largest areas (MOD-025). */
export const CALLOUT_LIMIT = 12;
/** An area whose normal · direction to the camera is not above this is turned away (nearly edge-on or behind). */
export const MIN_FACING = 0.1;
/**
 * Defaults of the gap between two chips, of the margin between a chip and the canvas edge and of the length of the line
 * between a point and its chip, in CSS pixels. The layer passes the sizes of the design tokens instead (`--mish-space-*`).
 */
export const LABEL_GAP = 6;
export const LABEL_MARGIN = 8;
export const CALLOUT_REACH = 32;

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

/** One chip to place: the anchor in canvas pixels and the chip's own size. */
export interface LayoutItem {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedCallout {
  key: string;
  /** The chip is above or below its point (the line goes up or down from it). */
  lift: 'up' | 'down';
  /** The chip extends to the right or to the left of the line (a chip near the canvas edge is shifted inwards). */
  side: 'left' | 'right';
  /** The point on the model. */
  anchor: { x: number; y: number };
  /** The chip's box. */
  box: { x: number; y: number; width: number; height: number };
  /** Length of the vertical line from the point to the chip's near edge. */
  line: number;
  /** Where the line ends: at the chip's near edge, straight above or below the point. */
  end: { x: number; y: number };
  /** How far the chip lies from where its side puts it (starting or ending at the line): the shift into the canvas. */
  shift: number;
}

export interface LayoutOptions {
  gap?: number;
  margin?: number;
  /** Length of the line between a point and its chip. */
  reach?: number;
  /**
   * Where each chip was the last time (by key): the chip tries that side and lift first and keeps them while they are
   * free, so chips do not jump from one side of their point to the other while the model turns (MOD-025). Without it
   * (or without an entry) the side is the one with more room.
   */
  previous?: ReadonlyMap<string, Pick<PlacedCallout, 'lift' | 'side'>>;
  /**
   * Boxes over the canvas the chips keep clear of where they can (#451, MOD-025), in canvas pixels: the rail, the view
   * cube and the camera panel. Neither a chip (with the gap) nor its line goes into one, unless there is no other place
   * for it – then it is placed as without them (the chrome is painted above it). They never cost a label: when keeping
   * clear of them would drop one that fits without them, the layout without them is used.
   */
  obstacles?: readonly LayoutBox[];
}

/** A rectangle in canvas pixels. */
export interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How many times a chip may be moved one chip further from its point (a longer line) to find room in a crowd. */
const STACK_LEVELS = 3;

type Box = LayoutBox;

const boxesOverlap = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

const boxHolds = (box: Box, x: number, y: number, pad: number) =>
  x >= box.x - pad && x <= box.x + box.width + pad && y >= box.y - pad && y <= box.y + box.height + pad;

/** A vertical segment at `x` between two heights meets a box (or passes within `pad` of it). */
const segmentMeets = (x: number, y1: number, y2: number, box: Box, pad: number) =>
  x >= box.x - pad &&
  x <= box.x + box.width + pad &&
  Math.max(y1, y2) >= box.y - pad &&
  Math.min(y1, y2) <= box.y + box.height + pad;

/** Slack for the float arithmetic of the clamp: a chip whose line reaches it within this is placed. */
const REACH_TOLERANCE = 0.5;

/**
 * Places the chips. `items` come in priority order (the selected area, then the largest). Each takes the first of its
 * candidates that is free: above its point (like the landing page) on the side with more room (or where it was last
 * time, `previous`), then the other side,
 * then below, then the same one chip further away (a longer line), up to {@link STACK_LEVELS} times. A candidate is free
 * when it is inside the canvas (a chip near a side edge is shifted inwards, its line stays at the point), overlaps no
 * chip already placed, has neither its line crossing a placed chip nor a placed line or point under its chip. Chips
 * first avoid the points of the items not placed yet too, so a chip of high priority does not hide a point; when
 * that leaves no room they may. Chips also keep clear of the `obstacles` (their box with the gap, their line), but less
 * firmly than of the later points: clear of both first, then of the later points, then of the chrome, then of neither
 * (#451); and when keeping clear of the chrome drops a label that the layout without it places, that layout is used
 * instead. An item with no free candidate is dropped – so there is never an overlap and never a chip outside the
 * canvas. A chip is at most as wide as the canvas less the margins (the layer cuts a longer text short). The result
 * keeps the input order.
 */
export function layoutCallouts(
  items: readonly LayoutItem[],
  canvas: { width: number; height: number },
  options: LayoutOptions = {},
): PlacedCallout[] {
  // A box of no size (an element not shown) is no obstacle.
  const obstacles = (options.obstacles ?? []).filter((o) => o.width > 0 && o.height > 0);
  const plain = place(items, canvas, options, []);
  if (!obstacles.length) return plain;
  // The chrome is a preference only: it never costs a label. When keeping off it would drop a label that fits without
  // it (a chip moved aside takes the room a later one needed), the layout without the chrome is used.
  const clear = place(items, canvas, options, obstacles);
  const kept = new Set(clear.map((p) => p.key));
  return plain.every((p) => kept.has(p.key)) ? clear : plain;
}

function place(
  items: readonly LayoutItem[],
  canvas: { width: number; height: number },
  options: LayoutOptions,
  obstacles: readonly LayoutBox[],
): PlacedCallout[] {
  const gap = options.gap ?? LABEL_GAP;
  const margin = options.margin ?? LABEL_MARGIN;
  const reach = options.reach ?? CALLOUT_REACH;
  const maxWidth = Math.max(0, canvas.width - 2 * margin);
  const placed: PlacedCallout[] = [];
  // In order of preference: clear of the chrome and of the later points, clear of the later points (a chip keeping off
  // the chrome must not cover a point of a later label and so push that label out), clear of the chrome, then none.
  const passes = obstacles.length
    ? [
        { avoidChrome: true, avoidLater: true },
        { avoidChrome: false, avoidLater: true },
        { avoidChrome: true, avoidLater: false },
        { avoidChrome: false, avoidLater: false },
      ]
    : [
        { avoidChrome: false, avoidLater: true },
        { avoidChrome: false, avoidLater: false },
      ];

  items.forEach((item, index) => {
    const width = Math.min(item.width, maxWidth);
    const height = item.height;
    if (width <= 0 || height <= 0) return;
    const before = options.previous?.get(item.key);
    const preferred = before?.side ?? (item.x < canvas.width / 2 ? 'right' : 'left');
    const sides = preferred === 'right' ? (['right', 'left'] as const) : (['left', 'right'] as const);
    const lifts = before?.lift === 'down' ? (['down', 'up'] as const) : (['up', 'down'] as const);
    // The chip may come as close to a side edge as its point is, within the margin, so its line always meets it.
    const near = Math.max(0, Math.min(margin, item.x));
    // The right limit of the chip: the point itself when it is within the margin of the edge (no float round trip).
    const limit = Math.min(canvas.width, Math.max(item.x, canvas.width - margin));
    const later = items.slice(index + 1);

    const free = (candidate: PlacedCallout, avoidLater: boolean, avoidChrome: boolean): boolean => {
      const { box, anchor, end } = candidate;
      if (box.y < margin || box.y + height > canvas.height - margin) return false;
      // The line must reach the chip (a point outside the canvas, far from the chip, has none).
      // (Half a pixel of tolerance: the clamp above adds and subtracts floats, which must not drop a chip that fits.)
      if (anchor.x < box.x - REACH_TOLERANCE || anchor.x > box.x + width + REACH_TOLERANCE) return false;
      for (const other of placed) {
        if (boxesOverlap(box, other.box, gap)) return false;
        if (boxHolds(box, other.anchor.x, other.anchor.y, gap) || boxHolds(other.box, anchor.x, anchor.y, gap))
          return false;
        if (segmentMeets(anchor.x, anchor.y, end.y, other.box, 0)) return false;
        if (segmentMeets(other.anchor.x, other.anchor.y, other.end.y, box, 0)) return false;
        // Two lines on top of each other, or a point on the other's line.
        const along = (a: PlacedCallout, b: PlacedCallout) =>
          Math.abs(a.anchor.x - b.anchor.x) <= gap &&
          Math.max(a.anchor.y, a.end.y) >= Math.min(b.anchor.y, b.end.y) &&
          Math.min(a.anchor.y, a.end.y) <= Math.max(b.anchor.y, b.end.y);
        if (along(candidate, other)) return false;
      }
      if (avoidLater && later.some((l) => boxHolds(box, l.x, l.y, gap))) return false;
      if (
        avoidChrome &&
        obstacles.some((o) => boxesOverlap(box, o, gap) || segmentMeets(anchor.x, anchor.y, end.y, o, 0))
      )
        return false;
      return true;
    };

    for (const { avoidChrome, avoidLater } of passes) {
      for (let level = 0; level < STACK_LEVELS; level++) {
        const line = reach + level * (height + gap);
        for (const lift of lifts) {
          for (const side of sides) {
            const start = side === 'right' ? item.x : item.x - width;
            const x = Math.min(Math.max(start, near), Math.max(near, limit - width));
            const y = lift === 'up' ? item.y - line - height : item.y + line;
            const candidate: PlacedCallout = {
              key: item.key,
              lift,
              side,
              anchor: { x: item.x, y: item.y },
              box: { x, y, width, height },
              line,
              end: { x: item.x, y: lift === 'up' ? item.y - line : item.y + line },
              shift: x - start,
            };
            if (free(candidate, avoidLater, avoidChrome)) {
              placed.push(candidate);
              return;
            }
          }
        }
      }
    }
  });

  // `placed` is in input order already (one pass, each item placed or dropped in turn).
  return placed;
}
