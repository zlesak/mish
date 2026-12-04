import * as THREE from 'three';
import type { AreaAnchor } from './areaFocus';
import { CALLOUT_LIMIT, facing, MIN_FACING, pickCallouts } from './calloutLayout';

/** One callout's dot on the canvas, in CSS pixels from its top left corner. */
export interface CalloutPoint {
  key: string;
  x: number;
  y: number;
  /** Cosine of the angle between the surface normal and the direction to the camera. */
  facing: number;
}

/** What is visible now: at most {@link CALLOUT_LIMIT} points (selected first, then the largest), and the canvas size. */
export interface CalloutFrame {
  width: number;
  height: number;
  items: CalloutPoint[];
}

export interface CalloutSource {
  camera: THREE.PerspectiveCamera;
  /** Canvas size in CSS pixels. */
  size: () => { width: number; height: number };
  /**
   * Which of the world points are hidden behind the model (the GPU depth test, {@link DepthProbe}); called only when
   * the camera is at rest. It may answer later (a promise): an answer for a camera that has moved since, or for
   * anchors that were replaced, is dropped. Without it nothing is hidden by occlusion.
   */
  hidden?: (points: readonly THREE.Vector3[]) => boolean[] | Promise<boolean[]>;
}

/** The camera must have stood still this long before the occlusion test runs: while it moves, nothing is tested. */
export const REST_MS = 120;
/** The occlusion test runs at most this often (about 4 per second, #286). */
export const OCCLUSION_INTERVAL_MS = 250;
/** Most areas tested for occlusion at once: the 12 shown and as many again to fill in for hidden ones. */
export const PROBE_LIMIT = 2 * CALLOUT_LIMIT;

const sameFrame = (a: CalloutFrame | null, b: CalloutFrame): boolean =>
  !!a &&
  a.width === b.width &&
  a.height === b.height &&
  a.items.length === b.items.length &&
  a.items.every((item, i) => {
    const other = b.items[i]!;
    return item.key === other.key && item.x === other.x && item.y === other.y;
  });

/**
 * Area callouts of the scene (#286): projects the anchors of the shown areas onto the canvas and decides which are
 * visible – on the canvas, facing the camera (surface normal · direction to the camera > {@link MIN_FACING}), not hidden
 * behind the model and within the limit of 12. Occlusion is tested only once the camera has rested for
 * {@link REST_MS}, at most every {@link OCCLUSION_INTERVAL_MS}, and in priority order until 12 visible areas are found
 * (a hidden area makes room for the next); while the camera moves the last result is kept. It does the work only when
 * something changed: the camera, the canvas size, the anchors or the selection. `update` is called by the render loop;
 * the frame goes to `onFrame` only when it differs from the last one. The layout of the labels is the host's (React)
 * job, the one pure function in calloutLayout.ts.
 */
export class CalloutTracker {
  private anchors: readonly AreaAnchor[] = [];
  private selected: string | null = null;
  private revision = 0;
  private seen = new Float64Array(36).fill(Number.NaN);
  private seenRevision = -1;
  private changedAt = Number.NEGATIVE_INFINITY;
  private hidden = new Set<string>();
  private probeAt = Number.NEGATIVE_INFINITY;
  private probed = new Float64Array(36).fill(Number.NaN);
  private probedRevision = -1;
  private last: CalloutFrame | null = null;
  /** Counts what makes an answer of the occlusion test obsolete: a moved camera, new anchors, leaving. */
  private generation = 0;
  private pending = false;
  private readonly scratch = new THREE.Vector3();

  constructor(
    private readonly source: CalloutSource,
    private readonly onFrame: (frame: CalloutFrame) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The anchors to track (`null` = none: the callouts are off or the areas are not known yet). */
  setAnchors(anchors: readonly AreaAnchor[] | null): void {
    this.anchors = anchors ?? [];
    this.hidden.clear();
    this.revision++;
    this.cancel();
  }

  /** Drops an occlusion test that is still on its way (leaving, the callouts off): its answer is ignored. */
  cancel(): void {
    this.generation++;
    this.pending = false;
  }

  /** The selected area has priority within the limit. */
  setSelected(key: string | null): void {
    if (key === this.selected) return;
    this.selected = key;
    this.revision++;
  }

  /** Called every animation frame: cheap while nothing changed. */
  update(): void {
    const { camera } = this.source;
    const { width, height } = this.source.size();
    if (!this.anchors.length || width <= 0 || height <= 0) {
      this.emit({ width, height, items: [] });
      return;
    }
    camera.updateMatrixWorld();
    const state = this.state(width, height);
    const now = this.now();
    const changed = this.seenRevision !== this.revision || !this.same(state, this.seen);
    if (changed) {
      this.seen.set(state);
      this.seenRevision = this.revision;
      this.changedAt = now;
      // A test started for the view before this one answers for a view that is gone.
      this.cancel();
    }
    const probeDue =
      !!this.source.hidden &&
      !this.pending &&
      (this.probedRevision !== this.revision || !this.same(state, this.probed)) &&
      now - this.changedAt >= REST_MS &&
      now - this.probeAt >= OCCLUSION_INTERVAL_MS;
    if (!changed && !probeDue) return;

    const { candidates, ordered } = this.candidates(width, height);
    if (probeDue) {
      this.probeAt = now;
      this.probedRevision = this.revision;
      this.probed.set(state);
      const answer = this.testOcclusion(ordered);
      if (answer) {
        // On its way: this frame is shown with the last result, the answer completes it (if the view still stands).
        this.pending = true;
        const generation = this.generation;
        void answer.then(
          () => {
            if (generation !== this.generation) return;
            this.pending = false;
            this.emit(this.frameOf(width, height));
          },
          () => {
            if (generation === this.generation) this.pending = false;
          },
        );
      }
    }
    this.emit(this.frameOf(width, height, { candidates, ordered }));
  }

  /** What faces the camera and is on the canvas, in priority order (only the first PROBE_LIMIT are considered). */
  private candidates(width: number, height: number) {
    const candidates = new Map<string, CalloutPoint>();
    const surfaces: { key: string; surface: number }[] = [];
    for (const anchor of this.anchors) {
      const point = this.project(anchor, width, height);
      if (!point) continue;
      candidates.set(anchor.key, point);
      surfaces.push({ key: anchor.key, surface: anchor.surface });
    }
    return { candidates, ordered: pickCallouts(surfaces, this.selected, PROBE_LIMIT) };
  }

  private frameOf(
    width: number,
    height: number,
    known: { candidates: Map<string, CalloutPoint>; ordered: string[] } = this.candidates(width, height),
  ): CalloutFrame {
    const items = known.ordered
      .filter((key) => !this.hidden.has(key))
      .slice(0, CALLOUT_LIMIT)
      .map((key) => known.candidates.get(key)!);
    return { width, height, items };
  }

  /** Drops what the next frame would otherwise keep (a model switch): everything is computed again. */
  reset(): void {
    this.revision++;
    this.hidden.clear();
    this.last = null;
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

  private same(a: Float64Array, b: Float64Array): boolean {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /** The anchor on the canvas, or `null` when it is turned away, behind the camera or outside the canvas. */
  private project(anchor: AreaAnchor, width: number, height: number): CalloutPoint | null {
    const { camera } = this.source;
    const [px, py, pz] = anchor.point;
    const toCamera = [camera.position.x - px, camera.position.y - py, camera.position.z - pz] as const;
    const cosine = facing(anchor.surfaceNormal, toCamera);
    if (cosine <= MIN_FACING) return null;
    const ndc = this.scratch.set(px, py, pz).project(camera);
    if (!Number.isFinite(ndc.x) || !Number.isFinite(ndc.y) || ndc.z < -1 || ndc.z > 1) return null;
    if (ndc.x < -1 || ndc.x > 1 || ndc.y < -1 || ndc.y > 1) return null;
    return {
      key: anchor.key,
      x: Math.round(((ndc.x + 1) / 2) * width * 10) / 10,
      y: Math.round(((1 - ndc.y) / 2) * height * 10) / 10,
      facing: cosine,
    };
  }

  /**
   * The depth test of the candidates, in priority order; what it hides stays hidden until the next test. Returns a
   * promise when the answer is not there yet (the hidden set is replaced when it arrives), else `null`.
   */
  private testOcclusion(keys: readonly string[]): Promise<void> | null {
    const test = this.source.hidden;
    if (!test || !keys.length) {
      this.hidden.clear();
      return null;
    }
    const byKey = new Map(this.anchors.map((a) => [a.key, a]));
    const points = keys.map((key) => new THREE.Vector3(...byKey.get(key)!.point));
    const generation = this.generation;
    const apply = (hidden: boolean[]) => {
      this.hidden.clear();
      keys.forEach((key, i) => {
        if (hidden[i]) this.hidden.add(key);
      });
    };
    const answer = test(points);
    if (!(answer instanceof Promise)) {
      apply(answer);
      return null;
    }
    return answer.then((hidden) => {
      if (generation === this.generation) apply(hidden);
    });
  }
}
