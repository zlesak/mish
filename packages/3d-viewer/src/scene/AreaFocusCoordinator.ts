import * as THREE from 'three';
import { focusDistance, type AreaFocus, type FocusView } from './areaFocus';
import type { CameraRig } from './CameraRig';
import type { Model } from './Model';
import type { AreaFocusInfo, SceneCallbacks } from './types';

/**
 * performance mark when the camera has arrived at a highlighted area (#268; detail: model, texture, colour, whether it
 * is occluded and how much). Not set when the user interrupts the flight.
 */
export const AREA_FOCUSED_MARK = 'mish:area-focused';

/** A highlighted area: the colour of an areas texture of a model. */
export interface AreaKey {
  modelId: string;
  textureId: string;
  color: string;
}

/** The last computed area focus, with the highlight it belongs to. */
export interface LastFocus extends AreaKey {
  focus: AreaFocus;
}

/** The focus of a drawn highlight, still being computed: of the selected area and of the correct one. */
export interface ComputedFocus {
  focus?: Promise<AreaFocus | null> | null | undefined;
  correctFocus?: Promise<AreaFocus | null> | undefined;
}

/** What the area focus needs from whoever draws the scene. */
export interface AreaFocusDeps {
  rig: Pick<CameraRig, 'camera' | 'flyTo' | 'focusView' | 'sinceRequest'>;
  /** `onAreaFocus` and `noAreaFocus` are read when they apply. */
  host: Pick<SceneCallbacks, 'onAreaFocus' | 'noAreaFocus'>;
  /** The model on screen. */
  model: () => Model | null;
  /** Stops the computation of a focus still running. */
  cancel: () => void;
  /** Starts the render loop, unless it runs. */
  start: () => void;
  /** A flight to an area has been set out. */
  flew?: () => void;
  /** Aborted by the scene's end: nothing flies, is said or marked afterwards. */
  signal: AbortSignal;
}

/**
 * The camera's view of highlighted areas (#268): flies to a selected area once its focus is computed, keeps the last
 * one for "Zaměřit oblast" and drops what the scene has moved on from.
 */
export class AreaFocusCoordinator {
  private lastFocus: LastFocus | null = null;
  /** The area and focus the camera was sent to last, until the scene leaves it ({@link drop}). */
  private sent: LastFocus | null = null;
  /** Bumped by every highlight and texture switch: a focus computed for an older one never flies. */
  private generation = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly deps: AreaFocusDeps) {}

  /** What a focus is computed for; `null` also when the host wants no area focus. */
  view(): FocusView | null {
    return this.deps.host.noAreaFocus ? null : this.deps.rig.focusView();
  }

  /**
   * A highlight starts now: a focus still being computed for an earlier one is dropped, and camera input from here on
   * (or since the view was held) wins over this one's flight.
   *
   * @returns takes the focus of the drawn highlight. The camera flies to the selected area – in the models detail, a
   * chapter's area link and a quiz texture question alike. A result opens with its correct area in view instead (also
   * without an answer), and keeps the selected area's focus – without an answer the correct one's – for "Zaměřit
   * oblast" ({@link focusArea}). The focus settles later, so the next highlight never waits for it; one that settles
   * after a newer highlight, a texture switch or the scene's end is dropped. With `keepView` (an area drawn again) the
   * camera stays.
   */
  highlight(): (computed: ComputedFocus, selected: AreaKey | null, correct: AreaKey | null, keepView: boolean) => void {
    const generation = ++this.generation;
    const untouched = this.deps.rig.sinceRequest();
    return (computed, selected, correct, keepView) => {
      if (!computed.focus) return;
      this.pending = Promise.all([computed.focus, computed.correctFocus]).then(
        ([focus, correctFocus]) => {
          if (this.deps.signal.aborted || generation !== this.generation) return;
          // Any camera input meanwhile keeps the view too (a preset, the default view, a turn, a drag).
          const free = !keepView && untouched();
          if (free && correct && correctFocus) this.fly(correctFocus, correct);
          if (!selected) {
            if (correct && correctFocus) this.lastFocus = { ...correct, focus: correctFocus };
            return;
          }
          if (!focus) return;
          if (free && !correct) this.fly(focus, selected);
          else this.lastFocus = { ...selected, focus };
        },
        // eslint-disable-next-line mish/no-dropped-rejection -- without the computed view the camera stays where it is
        () => undefined,
      );
    };
  }

  /**
   * Flies the camera to a highlighted area: to `position`, looking at `focus.target` on the area's surface (computed in
   * the mask worker). Remembered for {@link focusArea}; the host hears what hides the area, if anything.
   */
  private fly(focus: AreaFocus, key: AreaKey, position = new THREE.Vector3(...focus.position)): void {
    const { rig, signal, host } = this.deps;
    if (!rig.camera) return;
    this.lastFocus = { ...key, focus };
    this.sent = this.lastFocus;
    this.deps.flew?.();
    const { occluded, occlusion, occluders } = focus;
    const info: AreaFocusInfo = { ...key, occluded, occlusion, occluders: [...occluders] };
    rig.flyTo(position, new THREE.Vector3(...focus.target), () => {
      if (signal.aborted) return;
      performance.mark(AREA_FOCUSED_MARK, {
        detail: { ...key, occluded, occlusion, occluders: occluders.length },
      });
    });
    host.onAreaFocus?.(info);
  }

  /**
   * Flies the camera back to a highlighted area ("Zaměřit oblast") from the focus computed with its highlight; the
   * distance is recomputed for the current view (the canvas may have been resized). `false` when that area has no focus
   * (not highlighted on this model, or no triangle shows it).
   */
  focusArea(modelId: string, textureId: string, color: string): boolean {
    const last = this.lastFocus;
    if (this.deps.signal.aborted || !last) return false;
    if (this.deps.model()?.id !== modelId || last.modelId !== modelId) return false;
    if (last.textureId !== textureId || last.color.toLowerCase() !== color.toLowerCase()) return false;
    this.fly(last.focus, { modelId, textureId, color: last.color }, this.positionFor(last.focus));
    this.deps.start();
    return true;
  }

  /** Where the camera stands for `focus` in the current view. */
  private positionFor(focus: AreaFocus): THREE.Vector3 {
    const view = this.view();
    const distance = view ? focusDistance(focus.radius, view) : focus.distance;
    return new THREE.Vector3(...focus.direction).multiplyScalar(distance).add(new THREE.Vector3(...focus.target));
  }

  /**
   * The scene leaves the last highlighted area (another model, a texture, removed or cleared): a focus still being
   * computed for it must not fly the camera, and its computation is stopped.
   */
  drop(): void {
    this.sent = null;
    this.generation++;
    this.deps.cancel();
  }

  /**
   * Flies again to the area the camera was sent to, its distance counted for the view as it is now. What
   * {@link focusArea} flies to stays: in a result it is the selected area, not the correct one in view.
   */
  refit(): void {
    const { sent, lastFocus } = this;
    if (!sent || this.deps.signal.aborted || this.deps.model()?.id !== sent.modelId) return;
    const { focus, ...key } = sent;
    this.fly(focus, key, this.positionFor(focus));
    this.lastFocus = lastFocus;
    this.deps.start();
  }

  /** Settles when the focus of the last highlight has been applied or dropped. */
  settled(): Promise<void> {
    return this.pending;
  }

  /** The focus of the last highlighted area, e.g. what hides it; `null` before any. */
  last(): LastFocus | null {
    return this.lastFocus ? { ...this.lastFocus, focus: { ...this.lastFocus.focus } } : null;
  }
}
