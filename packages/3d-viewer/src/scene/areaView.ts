import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';
import type { WorldMesh } from './worldMesh';

/**
 * Which side a highlighted area is looked at from (#1001). Pure functions over points of the area, so that the whole
 * shape decides, not only its mean normal (which is near zero for a ring and then points anywhere). The camera turns
 * around the middle of the model; these say from which direction and how far.
 */

/** A point of the area with the surface there. */
export interface ViewSample {
  point: Vec3;
  normal: Vec3;
  /** Share of the whole it stands for; the weights of all samples add up to 1. */
  weight: number;
  /** The connected part it belongs to; `-1` for a part too small to be worth a view of its own. */
  part: number;
}

/** A sample whose surface faces the camera less than this (cosine) is not seen: the horizon of a curved area. */
export const MIN_SEEN_FACING = 0.25;
/** The view kept (the present or the default one) when it shows at least this much of what the best one does. */
export const KEEP_SHARE = 0.7;
/** What seeing every part of the area adds to a view. */
const PARTS_BONUS = 0.5;
/** A part counts as seen when this much of it is. */
const PART_SEEN = 0.25;
/** Views steeper than this (|y| of the direction) are worth less: sides over top and bottom. */
const STEEP = 0.5;
const STEEP_PENALTY = 0.3;

/** Candidate directions: rings of latitude of 16 and the two near-poles (orbit controls flip at the exact pole). */
export function viewCandidates(): Vec3[] {
  const out: Vec3[] = [];
  for (const degrees of [0, 25, -25, 50, -50, 70, -70]) {
    const elevation = (degrees * Math.PI) / 180;
    for (let k = 0; k < 16; k++) {
      const a = (2 * Math.PI * k) / 16;
      out.push([Math.cos(elevation) * Math.sin(a), Math.sin(elevation), Math.cos(elevation) * Math.cos(a)]);
    }
  }
  for (const y of [1, -1]) out.push(normalize([0, y, 0.1]));
  return out;
}

export interface ChosenView {
  direction: Vec3;
  /** The samples seen from there. */
  seen: ViewSample[];
}

/**
 * The direction (from the model towards the camera) an area is looked at from: the first of `preferred` showing
 * enough of what the best direction shows and as many of its parts, else the best one. A direction shows the area as much as its visible
 * samples turn towards it, more when it shows every part, less when it looks from above or below. With `must` (the
 * correct area of a result) only directions that show it well are taken, however much of `samples` another one would
 * show. `null` when no direction shows anything.
 */
export function chooseView(
  samples: readonly ViewSample[],
  hidden: (sample: ViewSample, direction: Vec3) => boolean,
  preferred: readonly Vec3[] = [],
  others: readonly Vec3[] = viewCandidates(),
  eye?: { centre: Vec3; distance: number },
  must?: readonly ViewSample[],
): ChosenView | null {
  const views = [...preferred, ...others];
  let allowed: (direction: Vec3) => boolean = () => true;
  if (must) {
    const own = scorer(must, hidden, eye);
    const scores = new Map(views.map((direction) => [direction, own(direction)]));
    let top = { value: 0, parts: 0 };
    for (const view of scores.values()) if (view.value > top.value + 1e-9) top = view;
    allowed = (direction) => {
      const view = scores.get(direction)!;
      return view.value >= top.value * KEEP_SHARE && view.parts >= top.parts;
    };
  }
  const score = scorer(samples, hidden, eye);
  const kept = preferred.filter(allowed).map(score);
  let best = { value: 0, direction: [0, 0, 1] as Vec3, seen: [] as ViewSample[], parts: 0 };
  for (const view of [...kept, ...others.filter(allowed).map(score)]) if (view.value > best.value + 1e-9) best = view;
  if (best.value === 0) return null;
  const view = kept.find((k) => k.value >= best.value * KEEP_SHARE && k.parts >= best.parts) ?? best;
  return { direction: view.direction, seen: view.seen };
}

/** How much of the area of `samples` a direction shows (see {@link chooseView}). */
function scorer(
  samples: readonly ViewSample[],
  hidden: (sample: ViewSample, direction: Vec3) => boolean,
  eye: { centre: Vec3; distance: number } | undefined,
) {
  const partWeight = new Map<number, number>();
  for (const s of samples) if (s.part >= 0) partWeight.set(s.part, (partWeight.get(s.part) ?? 0) + s.weight);
  return (direction: Vec3) => {
    let shown = 0;
    const seen: ViewSample[] = [];
    const perPart = new Map<number, number>();
    const camera = eye && add(eye.centre, scale(direction, eye.distance));
    for (const s of samples) {
      // With the camera's place known, each point is looked at along its own ray.
      const towards = camera ? normalize(sub(camera, s.point)) : direction;
      const facing = dot(s.normal, towards);
      if (facing < MIN_SEEN_FACING || hidden(s, towards)) continue;
      seen.push(s);
      shown += s.weight * facing;
      if (s.part >= 0) perPart.set(s.part, (perPart.get(s.part) ?? 0) + s.weight);
    }
    let parts = 0;
    for (const [part, weight] of partWeight) if ((perPart.get(part) ?? 0) >= weight * PART_SEEN) parts++;
    const bonus = partWeight.size > 1 ? (PARTS_BONUS * parts) / partWeight.size : 0;
    const steep = Math.max(0, Math.abs(direction[1]) - STEEP) / (1 - STEEP);
    return { value: seen.length ? (shown + bonus) * (1 - STEEP_PENALTY * steep) : 0, direction, seen, parts };
  };
}

/** Voxels along the longest side of the model. */
const VOXELS = 96;

/**
 * Whether the model hides a point from a direction, by a coarse grid of the voxels its surface passes through: built
 * once, linear in the triangles, and then a ray costs its length in voxels whatever the size of the model.
 */
export function occlusionGrid(world: readonly WorldMesh[]): (sample: ViewSample, direction: Vec3) => boolean {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of world) {
    const p = mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const c = p[i + k]!;
        if (c < min[k]!) min[k] = c;
        if (c > max[k]!) max[k] = c;
      }
  }
  const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / VOXELS;
  if (!(size > 0)) return () => false;
  const n = [0, 1, 2].map((k) => Math.floor((max[k]! - min[k]!) / size) + 1) as [number, number, number];
  const cells = new Uint8Array(n[0] * n[1] * n[2]);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.floor((x - min[0]) / size);
    const j = Math.floor((y - min[1]) / size);
    const k = Math.floor((z - min[2]) / size);
    cells[i + n[0] * (j + n[1] * k)] = 1;
  };
  for (const mesh of world) {
    const p = mesh.positions;
    const index = mesh.index;
    for (let t = 0; t < mesh.triangles; t++) {
      const a = (index ? index[t * 3]! : t * 3) * 3;
      const b = (index ? index[t * 3 + 1]! : t * 3 + 1) * 3;
      const c = (index ? index[t * 3 + 2]! : t * 3 + 2) * 3;
      const ax = p[a]!;
      const ay = p[a + 1]!;
      const az = p[a + 2]!;
      const ux = p[b]! - ax;
      const uy = p[b + 1]! - ay;
      const uz = p[b + 2]! - az;
      const vx = p[c]! - ax;
      const vy = p[c + 1]! - ay;
      const vz = p[c + 2]! - az;
      const longest = Math.max(
        ux * ux + uy * uy + uz * uz,
        vx * vx + vy * vy + vz * vz,
        (ux - vx) ** 2 + (uy - vy) ** 2 + (uz - vz) ** 2,
      );
      // A triangle within a voxel: its corners are enough. A larger one is filled point by point.
      const steps = longest <= size * size ? 1 : Math.min(4 * VOXELS, Math.ceil(Math.sqrt(longest) / (0.7 * size)));
      for (let i = 0; i <= steps; i++)
        for (let j = 0; i + j <= steps; j++) {
          const u = i / steps;
          const v = j / steps;
          mark(ax + ux * u + vx * v, ay + uy * u + vy * v, az + uz * u + vz * v);
        }
    }
  }
  return ({ point, normal }, direction) => {
    // From two voxels above the surface, so that it does not hide itself.
    let x = (point[0] + normal[0] * 2 * size - min[0]) / size;
    let y = (point[1] + normal[1] * 2 * size - min[1]) / size;
    let z = (point[2] + normal[2] * 2 * size - min[2]) / size;
    for (let step = 0; step < 2 * VOXELS; step++) {
      x += direction[0] * 0.8;
      y += direction[1] * 0.8;
      z += direction[2] * 0.8;
      const i = Math.floor(x);
      const j = Math.floor(y);
      const k = Math.floor(z);
      if (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]) return false;
      if (cells[i + n[0] * (j + n[1] * k)] === 1) return true;
    }
    return false;
  };
}

/** What the camera looks at and how far it stands, so that the distance can be counted again for another window. */
export interface Framing {
  /** Radius of the sphere around the model's box. */
  modelRadius: number;
  /** Where the seen part of the area is from what the camera looks at, towards the camera. */
  depth: number;
  /** How much of the model the smaller side of the window takes in, at the depth of the area. */
  window: number;
  /** How compact the model is, 0 (a long bone) to 1 (a ball). */
  compact: number;
  /** Per seen point: how far towards the camera and how far off the axis of view it is. */
  reach: readonly (readonly [number, number])[];
}

/** The model's box: its middle, the radius of the sphere around it and its sides. */
export interface ModelBox {
  centre: Vec3;
  radius: number;
  size: Vec3;
}

/** The area takes a third of the window's smaller side … */
const AREA_FILL = 3;
/** … a quarter for a small one, as long as the surroundings are not yet in view. */
const SMALL_FILL = 4;
/** The surroundings of an area: a little more than the model is wide, so an end of a long bone is whole. */
const AROUND_WIDTH = 1.2;
/** The window never takes in less than this share of the model's longest side. */
const MIN_LENGTH_SHARE = 0.2;

/**
 * Where the camera looks for the seen points of an area, and how much it takes in there. A compact model is looked at
 * in its middle. A long one is looked at on its longest axis, level with the area, only as far towards an end as keeps
 * that end at the edge of the window: turning across that axis stays around the model's middle.
 */
export function framingOf(
  seen: readonly ViewSample[],
  direction: Vec3,
  box: ModelBox,
  fallback: { point: Vec3; radius: number },
): { framing: Framing; look: Vec3 } {
  let middle: Vec3 = [0, 0, 0];
  let total = 0;
  for (const s of seen) {
    middle = add(middle, scale(s.point, s.weight));
    total += s.weight;
  }
  middle = total > 0 ? scale(middle, 1 / total) : fallback.point;
  const across =
    2 *
    Math.max(
      seen.reduce((r, s) => Math.max(r, length(sub(s.point, middle))), 0),
      fallback.radius * 0.5,
    );

  const [, width, longest] = [...box.size].sort((a, b) => a - b) as [number, number, number];
  const compact = longest > 0 ? Math.min(1, Math.max(0, (width / longest - 0.4) / 0.2)) : 1;
  const window = Math.max(
    AREA_FILL * across,
    Math.min(SMALL_FILL * across, AROUND_WIDTH * width),
    MIN_LENGTH_SHARE * longest,
  );
  const axis = box.size.indexOf(longest) as 0 | 1 | 2;
  const limit = Math.max(0, (longest - window) / 2) * (1 - compact);
  const look: [number, number, number] = [...box.centre];
  look[axis] += Math.min(limit, Math.max(-limit, middle[axis] - box.centre[axis]));

  const reach = seen.map((s): [number, number] => {
    const from = sub(s.point, look);
    return [dot(from, direction), length(cross(from, direction))];
  });
  return {
    framing: { modelRadius: box.radius, depth: dot(sub(middle, look), direction), window, compact, reach },
    look,
  };
}

/** A compact model is never brought closer than this share of the distance that shows it whole: its outline stays. */
export const COMPACT_SHARE = 0.62;
/** Share of the half field of view the area's points stay within. */
const IN_FRAME = 0.85;
/** Margin of the whole model's view, as the default view has it. */
const MODEL_MARGIN = 1.2;

/**
 * How far from what it looks at the camera stands: where the window takes in {@link Framing.window} around the area,
 * never closer than keeps the area in it or than a compact model stays recognisable, and never farther than the whole
 * model's view.
 */
export function viewDistance(
  framing: Framing,
  view: { fovY: number; aspect: number; minDistance: number; maxDistance: number },
): number {
  const halfV = view.fovY / 2;
  const half = Math.max(1e-4, Math.min(halfV, Math.atan(Math.tan(halfV) * view.aspect)));
  const whole = (framing.modelRadius * MODEL_MARGIN) / Math.sin(half);
  const tan = Math.tan(half * IN_FRAME);
  const needed = framing.reach.reduce((d, [z, off]) => Math.max(d, z + off / tan), 0);
  const around = framing.depth + framing.window / 2 / Math.tan(half);
  const distance = Math.min(whole, Math.max(around, needed, whole * COMPACT_SHARE * framing.compact));
  return Math.min(Math.max(view.minDistance, view.maxDistance), Math.max(view.minDistance, distance));
}
