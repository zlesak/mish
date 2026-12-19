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
 *   With the model's outline at rest (`outline`, #454) a chip goes outside the model where it fits, joined to its point
 *   by a straight slanted line; where it does not, it stays next to its point as above.
 */

import { CALLOUT_REACH, LABEL_GAP, LABEL_MARGIN } from './calloutMetrics';

export type Vec3 = readonly [number, number, number];

/** Most callouts at once; the selected area has priority, then the largest areas (MOD-025). */
export const CALLOUT_LIMIT = 12;
/** An area whose normal · direction to the camera is not above this is turned away (nearly edge-on or behind). */
export const MIN_FACING = 0.1;
export { CALLOUT_REACH, LABEL_GAP, LABEL_MARGIN };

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
  /**
   * #454: the chip lies outside the model's outline, on this side of it, and a straight slanted line runs from the
   * point to `end` – the middle of the chip's edge facing the point (`line` is its length; `shift` does not apply,
   * `side` and `lift` name the chip's corner on the line's side: left for a chip on the left, up for one above). Absent: the chip is next to its point with a vertical line (#302).
   */
  outside?: Direction;
}

/** A side of the model's outline a chip can lie on (#454). */
export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * The model's outline on the canvas (#454), from the coverage mask of the area-ID pass at rest (calloutOutline.ts), in
 * canvas pixels.
 */
export interface Outline {
  /** How far the model reaches left and right within the rows from `top` to `bottom`; `null`: not at all. */
  rows(top: number, bottom: number): readonly [number, number] | null;
  /** How far the model reaches up and down within the columns from `left` to `right`; `null`: not at all. */
  cols(left: number, right: number): readonly [number, number] | null;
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
  previous?: ReadonlyMap<string, Pick<PlacedCallout, 'lift' | 'side'> & Partial<PlacedCallout>>;
  /**
   * Boxes over the canvas the chips keep clear of where they can (#451, MOD-025), in canvas pixels: the rail, the view
   * cube and the camera panel. Neither a chip (with the gap) nor its line goes into one, unless there is no other place
   * for it – then it is placed as without them (the chrome is painted above it). They never cost a label: when keeping
   * clear of them would drop one that fits without them, the layout without them is used.
   */
  obstacles?: readonly LayoutBox[];
  /**
   * #454: the model's outline in this view (only at rest, from the area-ID pass). Each chip first tries a place outside
   * it: clear of the model by the gap, inside the canvas, clear of the chrome (always), of every chip, point and line
   * placed before and with its own line crossing none of theirs – the nearest such place to its point, the side it had
   * before winning a near tie. Without it (the camera moves) a chip that was outside the last time keeps its place
   * relative to its point while that place is free ({@link PlacedCallout.outside}, `previous`), so it follows the point
   * without a new layout. A chip with no place outside is placed next to its point as before.
   */
  outline?: Outline | null;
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
/** #454: how many places a chip outside the model tries along each side of the outline, either way from its point. */
const OUTSIDE_STEPS = 8;
/**
 * #454: at rest a chip goes back to the side of the outline it had unless another side is nearer by more than this
 * share (its line is shorter than this fraction of the line on the old side): no flipping on a near tie.
 */
const KEEP_SIDE = 0.8;
/**
 * #454: a place above or below the model counts its line this much longer: beside the model wins a near tie (its chips
 * stack along the model's side, and a line to one does not run down across the whole model).
 */
const ABOVE_BELOW = 1.25;
/** #454: a chip's offset along the model's side (a slanted line) costs this many times its distance out of the model. */
const ACROSS = 2;
/**
 * #454 (DEVCR M1): a chip goes on a side of the model only when its point lies in the half of the model facing that side,
 * give or take this share of the model's extent through the point.
 */
const NEAR_HALF = 0.15;

type Box = LayoutBox;
type Point = { x: number; y: number };

const boxesOverlap = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

const boxHolds = (box: Box, x: number, y: number, pad: number) =>
  x >= box.x - pad && x <= box.x + box.width + pad && y >= box.y - pad && y <= box.y + box.height + pad;

/** The segment from `a` to `b` meets a box (or passes within `pad` of it); its edges count (Liang–Barsky). */
function segmentMeets(a: Point, b: Point, box: Box, pad: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      t0 = Math.max(t0, r);
    } else {
      if (r < t0) return false;
      t1 = Math.min(t1, r);
    }
    return true;
  };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return (
    clip(-dx, a.x - box.x + pad) &&
    clip(dx, box.x + box.width + pad - a.x) &&
    clip(-dy, a.y - box.y + pad) &&
    clip(dy, box.y + box.height + pad - a.y)
  );
}

const turn = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

/** Distance from `p` to the segment from `a` to `b`. */
export function distanceTo(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Two lines cross, or one passes within `gap` of the other's point (#454: a slanted line is involved). */
export function linesMeet(a: PlacedCallout, b: PlacedCallout, gap: number): boolean {
  const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const crossing =
    sign(turn(b.anchor, b.end, a.anchor)) * sign(turn(b.anchor, b.end, a.end)) < 0 &&
    sign(turn(a.anchor, a.end, b.anchor)) * sign(turn(a.anchor, a.end, b.end)) < 0;
  return (
    crossing ||
    distanceTo(a.anchor, b.anchor, b.end) <= gap ||
    distanceTo(b.anchor, a.anchor, a.end) <= gap ||
    distanceTo(a.end, b.anchor, b.end) <= gap ||
    distanceTo(b.end, a.anchor, a.end) <= gap
  );
}

/** Slack for the float arithmetic of the clamp: a chip whose line reaches it within this is placed. */
const REACH_TOLERANCE = 0.5;

/**
 * Places the chips. `items` come in priority order (the selected area, then the largest). With the model's outline
 * (`outline`, #454) – or, while the camera moves, a place outside it from the last time (`previous`) – each first tries
 * the places outside the model (see {@link LayoutOptions.outline}). Otherwise, and when none is free, it takes the first
 * of its candidates next to its point that is free: above its point (like the landing page) on the side with more room
 * (or where it was last time, `previous`), then the other side,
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
  const plain = place(items, canvas, options, [], obstacles);
  if (!obstacles.length) return plain;
  // The chrome is a preference only: it never costs a label. When keeping off it would drop a label that fits without
  // it (a chip moved aside takes the room a later one needed), the layout without the chrome is used.
  const clear = place(items, canvas, options, obstacles, obstacles);
  const kept = new Set(clear.map((p) => p.key));
  return plain.every((p) => kept.has(p.key)) ? clear : plain;
}

/** #454: a chip outside the model on side `outside` at `box`, its line from the point to the middle of its near edge. */
function outsideAt(key: string, anchor: Point, outside: Direction, box: Box): PlacedCallout {
  const { x, y, width, height } = box;
  const end =
    outside === 'right'
      ? { x, y: y + height / 2 }
      : outside === 'left'
        ? { x: x + width, y: y + height / 2 }
        : { x: x + width / 2, y: outside === 'up' ? y + height : y };
  return {
    key,
    // The chip's corner on its line's side (the layer moves the chip from there to its box).
    lift: outside === 'up' ? 'up' : 'down',
    side: outside === 'left' ? 'left' : 'right',
    anchor: { x: anchor.x, y: anchor.y },
    box,
    line: Math.hypot(end.x - anchor.x, end.y - anchor.y),
    end,
    shift: 0,
    outside,
  };
}

/**
 * #454: the places outside the model for a chip of `width` × `height` at `item`, nearest first: on each side of the
 * outline, level with the point and then a half chip at a time either way, beyond the farthest reach of the model
 * across the chip's rows (columns) with the gap around it, plus the gap again (the line stays visible) – so clear of the
 * model whatever its shape; only on a side whose half of the model holds the point ({@link NEAR_HALF}). The nearest wins – the way out of the model plus twice the
 * way along its side ({@link ACROSS}), so a line about level with its chip before a steep one –, beside the model
 * before above or below it on a near tie ({@link ABOVE_BELOW}) and the side it had before (`prior`) before another
 * ({@link KEEP_SIDE}).
 */
function outsidePlaces(
  item: LayoutItem,
  width: number,
  height: number,
  gap: number,
  outline: Outline,
  prior: Direction | undefined,
): PlacedCallout[] {
  const found: { place: PlacedCallout; cost: number }[] = [];
  // The near half (DEVCR M1): a side is open only when the point lies in the half of the model facing it – measured on
  // the model's extent through the point (its row for left and right, its column for up and down), with a tolerance of
  // NEAR_HALF of that extent – so no line runs out through the far edge across the whole model.
  const row = outline.rows(item.y - 1, item.y + 1);
  const col = outline.cols(item.x - 1, item.x + 1);
  const opens = (outside: Direction): boolean => {
    const extent = outside === 'left' || outside === 'right' ? row : col;
    if (!extent) return true;
    const middle = (extent[0] + extent[1]) / 2;
    const slack = NEAR_HALF * (extent[1] - extent[0]);
    const at = outside === 'left' || outside === 'right' ? item.x : item.y;
    return outside === 'right' || outside === 'down' ? at >= middle - slack : at <= middle + slack;
  };
  const open = new Set((['left', 'right', 'up', 'down'] as const).filter(opens));
  const add = (outside: Direction, x: number, y: number) => {
    if (!open.has(outside)) return;
    const place = outsideAt(item.key, item, outside, { x, y, width, height });
    // The way out of the model counts once, the way along its side twice: a line about level with its chip (or
    // plumb above or below it) before a steep one across the model.
    const vertical = outside === 'up' || outside === 'down';
    const dx = Math.abs(place.end.x - item.x);
    const dy = Math.abs(place.end.y - item.y);
    const way = vertical ? dy + ACROSS * dx : dx + ACROSS * dy;
    found.push({ place, cost: way * (outside === prior ? KEEP_SIDE : 1) * (vertical ? ABOVE_BELOW : 1) });
  };
  for (let step = 0; step <= OUTSIDE_STEPS; step++)
    for (const sign of step ? [-1, 1] : [1]) {
      const y = item.y - height / 2 + (sign * step * (height + gap)) / 2;
      const across = outline.rows(y - gap, y + height + gap);
      add('right', Math.max(across?.[1] ?? item.x, item.x) + 2 * gap, y);
      add('left', Math.min(across?.[0] ?? item.x, item.x) - 2 * gap - width, y);
      const x = item.x - width / 2 + (sign * step * (width + gap)) / 2;
      const along = outline.cols(x - gap, x + width + gap);
      add('up', x, Math.min(along?.[0] ?? item.y, item.y) - 2 * gap - height);
      add('down', x, Math.max(along?.[1] ?? item.y, item.y) + 2 * gap);
    }
  // A stable sort: equal costs keep the order above (level with the point first).
  return found.sort((a, b) => a.cost - b.cost).map(({ place }) => place);
}

function place(
  items: readonly LayoutItem[],
  canvas: { width: number; height: number },
  options: LayoutOptions,
  obstacles: readonly LayoutBox[],
  chrome: readonly LayoutBox[],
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

    const free = (
      candidate: PlacedCallout,
      avoidLater: boolean,
      avoidChrome: boolean,
      boxes: readonly LayoutBox[],
    ): boolean => {
      const { box, anchor, end } = candidate;
      if (box.y < margin || box.y + height > canvas.height - margin) return false;
      // (A chip next to its point is kept inside sideways by the clamp; one outside the model must fit as it is.)
      if (candidate.outside && (box.x < margin || box.x + width > canvas.width - margin)) return false;
      // The line must reach the chip (a point outside the canvas, far from the chip, has none).
      // (Half a pixel of tolerance: the clamp above adds and subtracts floats, which must not drop a chip that fits.)
      if (!candidate.outside && (anchor.x < box.x - REACH_TOLERANCE || anchor.x > box.x + width + REACH_TOLERANCE))
        return false;
      for (const other of placed) {
        if (boxesOverlap(box, other.box, gap)) return false;
        if (boxHolds(box, other.anchor.x, other.anchor.y, gap) || boxHolds(other.box, anchor.x, anchor.y, gap))
          return false;
        if (segmentMeets(anchor, end, other.box, 0)) return false;
        if (segmentMeets(other.anchor, other.end, box, 0)) return false;
        if (candidate.outside || other.outside) {
          if (linesMeet(candidate, other, gap)) return false;
          continue;
        }
        // Two lines on top of each other, or a point on the other's line.
        const along = (a: PlacedCallout, b: PlacedCallout) =>
          Math.abs(a.anchor.x - b.anchor.x) <= gap &&
          Math.max(a.anchor.y, a.end.y) >= Math.min(b.anchor.y, b.end.y) &&
          Math.min(a.anchor.y, a.end.y) <= Math.max(b.anchor.y, b.end.y);
        if (along(candidate, other)) return false;
      }
      if (avoidLater && later.some((l) => boxHolds(box, l.x, l.y, gap))) return false;
      // A slanted line runs over the model: it keeps off the points still to come (their own lines start there).
      if (candidate.outside && later.some((l) => distanceTo(l, anchor, end) <= gap)) return false;
      if (avoidChrome && boxes.some((o) => boxesOverlap(box, o, gap) || segmentMeets(anchor, end, o, 0))) return false;
      return true;
    };

    // #454: outside the model first – with the outline at rest, or following the point from where it was outside.
    const outside = options.outline
      ? outsidePlaces(item, width, height, gap, options.outline, before?.outside)
      : before?.outside && before.end && before.anchor
        ? [following(item, width, height, before as PlacedCallout)]
        : [];
    for (const candidate of outside) {
      if (free(candidate, true, true, chrome)) {
        placed.push(candidate);
        return;
      }
    }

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
            if (free(candidate, avoidLater, avoidChrome, obstacles)) {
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

/**
 * #454: while the camera moves, a chip that was outside the model keeps its place relative to its point: its line's
 * end moves with the point, the chip (at its current size) keeps to that end on the same side.
 */
function following(item: LayoutItem, width: number, height: number, before: PlacedCallout): PlacedCallout {
  const side = before.outside!;
  const x = before.end.x + item.x - before.anchor.x;
  const y = before.end.y + item.y - before.anchor.y;
  const box =
    side === 'right'
      ? { x, y: y - height / 2, width, height }
      : side === 'left'
        ? { x: x - width, y: y - height / 2, width, height }
        : { x: x - width / 2, y: side === 'up' ? y - height : y, width, height };
  return outsideAt(item.key, item, side, box);
}
