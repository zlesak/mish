import * as THREE from 'three';
import type { AreaAnchor } from './areaAnchors';
import type { Vec3 } from './vec3';
import { CALLOUT_LIMIT, facing, layoutCallouts, MIN_FACING, pickCallouts, type Outline } from './calloutLayout';

/** One callout's dot on the canvas, in CSS pixels from its top left corner. */
export interface CalloutPoint {
  key: string;
  x: number;
  y: number;
  /** Cosine of the angle between the surface normal and the direction to the camera (1 where it is not known). */
  facing: number;
}

/** What is visible now: at most {@link CALLOUT_LIMIT} points (selected first, then the largest), and the canvas size. */
export interface CalloutFrame {
  width: number;
  height: number;
  items: CalloutPoint[];
  /**
   * The dots come from an area-ID pass of exactly this view (#453): each sits in the middle of its area's visible part.
   * `false` (or absent) while the camera moves, before the first pass and without one (the dots are then the anchors').
   */
  settled?: boolean;
  /** #454: the model's outline in this view, from the same pass (only when `settled`): labels go outside it. */
  outline?: Outline | null;
  /**
   * The layout of the labels (calloutLayout.ts): it comes with the frame, so it is part of the callouts' on-demand
   * chunk (#454), not of the viewer's chunk the layer is in. Absent only in a frame made up by a test.
   */
  layout?: typeof layoutCallouts;
}

/** The pass's answer: the areas it saw and (#454) the model's outline in that view, when the pass tells it. */
export type SeenAreas = ReadonlyMap<string, SeenArea> & { outline?: Outline | null };

/** An area the area-ID pass saw, with the place for its dot: a point on the model and the surface's normal there. */
export interface SeenArea {
  point: Vec3;
  /** `null`: not known; the point is then taken as facing the camera. */
  normal: Vec3 | null;
}

export interface CalloutSource {
  camera: THREE.PerspectiveCamera;
  /** Canvas size in CSS pixels. */
  size: () => { width: number; height: number };
  /**
   * The areas visible from the camera as it is now, each with the place of its dot in the middle of its visible part
   * (the area-ID pass, AreaIdPass); an area hidden behind the model or seen only as a sliver is not there. Called only
   * when the camera is at rest. It may answer later (a promise): an answer for a camera that has moved since, or for
   * anchors that were replaced, is dropped. `null` (or no source): not known – the anchors decide, nothing is hidden.
   */
  visible?: () => SeenAreas | null | Promise<SeenAreas | null>;
}

/** The camera must have stood still this long before the area-ID pass runs: while it moves, nothing is drawn for it. */
export const REST_MS = 120;
/** The area-ID pass runs at most this often (about 4 per second, #286, #453). */
export const PASS_INTERVAL_MS = 250;
/** A pass that has not answered after this long is given up (the labels never wait for it). */
export const PENDING_MS = 3000;
/**
 * The main anchor is taken while its surface faces the camera at least this much (cosine); below, the most facing of
 * the alternatives. No hysteresis (#453): once the main anchor faces the camera well again, the label returns to it.
 */
export const GOOD_FACING = 0.35;
/**
 * The camera counts as at rest while nothing it shows moves by this much on the canvas (CSS px) – the areas' anchors and
 * the dots' places, projected (#453). OrbitControls' damping keeps changing the camera by fractions of a pixel for about
 * 2.5 s after the visible movement stopped (half a second); an exact comparison would hold the pass back all that time.
 * The movement is measured against the view last taken as a change, so a slow drift adds up and is not lost. The points
 * measured: the anchors, the dots' places and six points around the anchors' middle at least a quarter of the camera's
 * distance away (a turn about any point shows on them, also when every anchor sits on the axis of the turn).
 */
export const REST_PX = 0.1;
/** At most this many points are projected to tell how far the view moved (anchors first, then the dots' places). */
const SHIFT_POINTS = 64;

const sameFrame = (a: CalloutFrame | null, b: CalloutFrame): boolean =>
  !!a &&
  a.width === b.width &&
  a.height === b.height &&
  !!a.settled === !!b.settled &&
  a.outline === b.outline &&
  a.items.length === b.items.length &&
  a.items.every((item, i) => {
    const other = b.items[i]!;
    return item.key === other.key && item.x === other.x && item.y === other.y;
  });

/**
 * Area callouts of the scene (#286, #453): decides which areas are labelled and where their dots are on the canvas –
 * on the canvas, facing the camera (surface normal · direction to the camera > {@link MIN_FACING}), visible, within
 * the limit of 12 (selected first, then the largest).
 *
 * Once the camera has rested for {@link REST_MS} (and at most every {@link PASS_INTERVAL_MS}) the area-ID pass says
 * which areas are visible and where the middle of each one's visible part is; the dot goes there. While the camera
 * moves nothing is drawn for the pass: a dot stays on the spot of the surface the last pass gave it (projected with
 * the moving camera), so it does not slide; an area the last pass found hidden stays hidden; any other area (one that
 * was turned away then) is placed at its anchor – the main one while it faces the camera at least {@link GOOD_FACING},
 * else the most facing alternative. Before the first pass, and without one, the anchors place every dot.
 *
 * It does the work only when something changed: the camera, the canvas size, the anchors or the selection. `update`
 * is called by the render loop; the frame goes to `onFrame` only when it differs from the last one. The layout of the
 * labels is the host's (React) job, with the one pure function in calloutLayout.ts that each frame brings along
 * (`layout`, so it loads with this chunk) and, at rest, the model's outline (`outline`, #454).
 */
export class CalloutTracker {
  private anchors: readonly AreaAnchor[] = [];
  private selected: string | null = null;
  private revision = 0;
  private seen = new Float64Array(36).fill(Number.NaN);
  private seenRevision = -1;
  private changedAt = Number.NEGATIVE_INFINITY;
  private passAt = Number.NEGATIVE_INFINITY;
  private passed = new Float64Array(36).fill(Number.NaN);
  private passedRevision = -1;
  private last: CalloutFrame | null = null;
  /** Counts what makes an answer of the pass obsolete: a moved camera, new anchors, leaving. */
  private generation = 0;
  private pending = false;
  /** The last pass's answer: the visible areas and their places; `null` before it (or when it could not tell). */
  private rested: SeenAreas | null = null;
  /** The view the last answer is for. */
  private restedState: Float64Array | null = null;
  private restedRevision = -1;
  /** Areas that faced the camera at the last pass but were not seen (behind the model, a sliver): hidden while moving. */
  private readonly hidden = new Set<string>();
  private readonly scratch = new THREE.Vector3();

  constructor(
    private readonly source: CalloutSource,
    private readonly onFrame: (frame: CalloutFrame) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The anchors to track (`null` = none: the callouts are off or the areas are not known yet). */
  setAnchors(anchors: readonly AreaAnchor[] | null): void {
    this.anchors = anchors ?? [];
    this.forget();
    this.revision++;
    this.cancel();
  }

  /** Drops a pass that is still on its way (leaving, the callouts off): its answer is ignored. */
  cancel(): void {
    this.generation++;
    // The view it was for has no answer: it is to be tried again.
    if (this.pending) this.passedRevision = -1;
    this.pending = false;
  }

  /** The selected area has priority within the limit. */
  setSelected(key: string | null): void {
    if (key === this.selected) return;
    this.selected = key;
    this.revision++;
  }

  /** Drops what the next frame would otherwise keep (a model switch): everything is computed again. */
  reset(): void {
    this.revision++;
    this.forget();
    this.last = null;
  }

  /**
   * Called every animation frame: cheap while nothing changed.
   *
   * @returns whether a pass is still to come: it needs further frames (the rest before it, its timeout)
   */
  update(): boolean {
    const { camera } = this.source;
    const { width, height } = this.source.size();
    if (!this.anchors.length || width <= 0 || height <= 0) {
      // The host holds no dots now: the next view is sent, the same as the last one or not.
      this.seenRevision = -1;
      this.emit({ width, height, items: [], settled: false, layout: layoutCallouts });
      return false;
    }
    camera.updateMatrixWorld();
    const state = this.state(width, height);
    const now = this.now();
    const changed = this.seenRevision !== this.revision || !this.same(state, this.seen);
    if (changed) {
      this.seen.set(state);
      this.seenRevision = this.revision;
      this.changedAt = now;
      // A pass started for the view before this one answers for a view that is gone.
      this.cancel();
    }
    if (this.pending && now - this.passAt > PENDING_MS) {
      this.cancel();
    }
    const passDue =
      !!this.source.visible &&
      !this.pending &&
      (this.passedRevision !== this.revision || !this.same(state, this.passed)) &&
      now - this.changedAt >= REST_MS &&
      now - this.passAt >= PASS_INTERVAL_MS;
    const waiting = () =>
      !!this.source.visible &&
      (this.pending || this.passedRevision !== this.revision || !this.same(state, this.passed));
    if (!changed && !passDue) return waiting();

    if (passDue) {
      this.passAt = now;
      this.passedRevision = this.revision;
      this.passed.set(state);
      const answer = this.source.visible!();
      const generation = this.generation;
      const revision = this.revision;
      const apply = (visible: SeenAreas | null) => {
        this.apply(visible, state, revision, width, height);
      };
      if (answer instanceof Promise) {
        // On its way: this frame is shown with what is known, the answer completes it (if the view still stands).
        this.pending = true;
        void answer.then(
          (visible) => {
            if (generation !== this.generation) return;
            this.pending = false;
            apply(visible);
            this.emit(this.frameOf(width, height, state));
          },
          () => {
            if (generation === this.generation) this.pending = false;
          },
        );
      } else apply(answer);
    }
    this.emit(this.frameOf(width, height, state));
    return waiting();
  }

  private forget(): void {
    this.extent = null;
    this.rested = null;
    this.restedState = null;
    this.hidden.clear();
  }

  /** Takes the pass's answer for the view `state`. */
  private apply(visible: SeenAreas | null, state: Float64Array, revision: number, width: number, height: number): void {
    this.hidden.clear();
    if (!visible) {
      this.forget();
      return;
    }
    this.rested = visible;
    this.restedState = state;
    this.restedRevision = revision;
    // What the anchors would show now but the pass did not see stays hidden until the next pass.
    for (const anchor of this.anchors)
      if (!visible.has(anchor.key) && this.atAnchor(anchor, width, height)) this.hidden.add(anchor.key);
  }

  private frameOf(width: number, height: number, state: Float64Array): CalloutFrame {
    const points = new Map<string, CalloutPoint>();
    const surfaces: { key: string; surface: number }[] = [];
    for (const anchor of this.anchors) {
      const point = this.place(anchor, width, height);
      if (!point) continue;
      points.set(anchor.key, point);
      surfaces.push({ key: anchor.key, surface: anchor.surface });
    }
    const items = pickCallouts(surfaces, this.selected, CALLOUT_LIMIT).map((key) => points.get(key)!);
    const settled =
      !!this.rested &&
      this.restedRevision === this.revision &&
      !!this.restedState &&
      this.same(state, this.restedState);
    // The outline holds for the view of the pass only: while the camera moves the labels follow their dots (#454).
    return settled
      ? { width, height, items, settled, outline: this.rested!.outline ?? null, layout: layoutCallouts }
      : { width, height, items, settled, layout: layoutCallouts };
  }

  /** Where an area's dot is now, or `null` when it has none in this view. */
  private place(anchor: AreaAnchor, width: number, height: number): CalloutPoint | null {
    const seen = this.rested?.get(anchor.key);
    if (seen) {
      const point = this.projectSpot(anchor.key, seen.point, seen.normal, width, height);
      if (point) return point;
    }
    if (this.hidden.has(anchor.key)) return null;
    return this.atAnchor(anchor, width, height);
  }

  private emit(frame: CalloutFrame): void {
    if (sameFrame(this.last, frame)) return;
    this.last = frame;
    this.onFrame(frame);
  }

  /** Camera pose + projection + canvas size, to see whether anything the callouts depend on changed. */
  private state(width: number, height: number): Float64Array {
    const state = new Float64Array(36);
    const { camera } = this.source;
    state.set(camera.matrixWorld.elements, 0);
    state.set(camera.projectionMatrix.elements, 16);
    state[32] = width;
    state[33] = height;
    return state;
  }

  /** The middle of the anchors (main places and alternatives) and half their extent, for {@link shift}. */
  private extent: { centre: Vec3; radius: number } | null = null;

  /** The same canvas size and nothing on it moved by {@link REST_PX} or more between the views `a` and `b`. */
  private same(a: Float64Array, b: Float64Array): boolean {
    if (a[32] !== b[32] || a[33] !== b[33]) return false;
    let exact = true;
    for (let i = 0; i < 32; i++)
      if (a[i] !== b[i]) {
        exact = false;
        break;
      }
    return exact || this.shift(a, b) < REST_PX;
  }

  /**
   * How far (CSS px) the points the callouts show – the main anchors and the dots' places – move on the canvas from view
   * `a` to view `b`; `Infinity` when none can be told (all behind the camera, a broken matrix).
   */
  private shift(a: Float64Array, b: Float64Array): number {
    const clipA = this.clip(a, this.clipA);
    const clipB = this.clip(b, this.clipB);
    if (!clipA || !clipB) return Number.POSITIVE_INFINITY;
    const width = a[32]!;
    const height = a[33]!;
    let most = -1;
    let count = 0;
    const measure = (point: Vec3) => {
      const p = this.toCanvas(clipA, point, width, height);
      const q = this.toCanvas(clipB, point, width, height);
      if (!p || !q) return;
      most = Math.max(most, Math.hypot(p[0] - q[0], p[1] - q[1]));
    };
    const extent = (this.extent ??= this.extentOf());
    if (extent) {
      const [cx, cy, cz] = extent.centre;
      const radius = Math.max(extent.radius, 0.25 * Math.hypot(a[12]! - cx, a[13]! - cy, a[14]! - cz));
      for (let axis = 0; axis < 3; axis++)
        for (const sign of [-1, 1]) {
          const probe: [number, number, number] = [cx, cy, cz];
          probe[axis]! += sign * radius;
          measure(probe);
        }
    }
    for (const anchor of this.anchors) {
      if (count++ >= SHIFT_POINTS) break;
      measure(anchor.point);
    }
    if (this.rested)
      for (const seen of this.rested.values()) {
        if (count++ >= 2 * SHIFT_POINTS) break;
        measure(seen.point);
      }
    return most < 0 ? Number.POSITIVE_INFINITY : most;
  }

  private extentOf(): { centre: Vec3; radius: number } | null {
    const box = new THREE.Box3();
    const add = ([x, y, z]: Vec3) => void box.expandByPoint(this.scratch.set(x, y, z));
    for (const anchor of this.anchors) {
      add(anchor.point);
      for (const spot of anchor.alternatives ?? []) add(spot.point);
    }
    if (box.isEmpty()) return null;
    const centre = box.getCenter(new THREE.Vector3());
    return { centre: [centre.x, centre.y, centre.z], radius: box.getSize(new THREE.Vector3()).length() / 2 };
  }

  private readonly clipA = new THREE.Matrix4();
  private readonly clipB = new THREE.Matrix4();
  private readonly view = new THREE.Matrix4();

  /** projection · view of a state (its camera's matrixWorld and projectionMatrix), or `null` when it has no inverse. */
  private clip(state: Float64Array, into: THREE.Matrix4): THREE.Matrix4 | null {
    this.view.fromArray(state, 0);
    if (this.view.determinant() === 0) return null;
    this.view.invert();
    return into.fromArray(state, 16).multiply(this.view);
  }

  /** A point on the canvas (CSS px) with the clip matrix `m`, or `null` behind the camera. */
  private toCanvas(m: THREE.Matrix4, [x, y, z]: Vec3, width: number, height: number): [number, number] | null {
    const e = m.elements;
    const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
    if (!(w > 0)) return null;
    const cx = (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / w;
    const cy = (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / w;
    return [((cx + 1) / 2) * width, ((1 - cy) / 2) * height];
  }

  /**
   * The anchor on the canvas, or `null` when it is turned away, behind the camera or outside the canvas. An area has
   * several places to attach to (`alternatives`): the main one while it faces the camera at least {@link GOOD_FACING},
   * else the most facing one, so a ring or tube area is labelled from any side. Nothing is remembered between frames:
   * once the main place faces the camera well again, the label is back on it (#453).
   */
  private atAnchor(anchor: AreaAnchor, width: number, height: number): CalloutPoint | null {
    const main = this.projectSpot(anchor.key, anchor.point, anchor.surfaceNormal, width, height);
    if (main && main.facing >= GOOD_FACING) return main;
    let best = main;
    for (const spot of anchor.alternatives ?? []) {
      const candidate = this.projectSpot(anchor.key, spot.point, spot.surfaceNormal, width, height);
      if (candidate && (!best || candidate.facing > best.facing)) best = candidate;
    }
    return best;
  }

  private projectSpot(
    key: string,
    point: Vec3,
    surfaceNormal: Vec3 | null,
    width: number,
    height: number,
  ): CalloutPoint | null {
    const { camera } = this.source;
    const [px, py, pz] = point;
    const toCamera = [camera.position.x - px, camera.position.y - py, camera.position.z - pz] as const;
    const cosine = surfaceNormal ? facing(surfaceNormal, toCamera) : 1;
    if (cosine <= MIN_FACING) return null;
    const ndc = this.scratch.set(px, py, pz).project(camera);
    if (!Number.isFinite(ndc.x) || !Number.isFinite(ndc.y) || ndc.z < -1 || ndc.z > 1) return null;
    if (ndc.x < -1 || ndc.x > 1 || ndc.y < -1 || ndc.y > 1) return null;
    return {
      key,
      x: Math.round(((ndc.x + 1) / 2) * width * 10) / 10,
      y: Math.round(((1 - ndc.y) / 2) * height * 10) / 10,
      facing: cosine,
    };
  }
}
