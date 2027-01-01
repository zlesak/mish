import type { createStageControl } from './StageControl';
import type * as THREE from 'three';
import type { AreaFocus } from './areaFocus';

/** Request headers for model and texture downloads (R16: `Authorization: Bearer …`, never a token in the URL). */
export type AuthHeaders = Record<string, string>;

/**
 * What the scene is doing while it downloads or parses. The UI turns a phase into a text from the `viewer` namespace
 * of @mish/i18n; the old system sent English sentences ("Parsing model") to the server instead.
 */
export type LoadPhase =
  | 'preparing'
  | 'downloading-model'
  | 'cached-model'
  | 'parsing-model'
  | 'model-loaded'
  | 'downloading-texture'
  | 'texture-loaded'
  | 'done'
  | 'error';

/** `percent` is 0–100, or -1 when the total size is unknown (indeterminate). */
export type ProgressCallback = (percent: number, phase: LoadPhase) => void;

/** One texture of a model kept with its id (the old `ITextureData`). */
export interface TextureEntry {
  textureId: string;
  texture: THREE.Texture;
}

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** Result of switching a model or texture: which other texture is now shown (`null` = main texture). */
export interface ModelSwitchResult<M> {
  model: M;
  lastSelectedTextureId: string | null;
}

export interface MaskResult<M> extends ModelSwitchResult<M> {
  /**
   * Where the camera should look at the selected area (#268), settling after the highlight; resolves to `null` when
   * no triangle shows the area, it failed or it was cancelled. `null` when no focus was asked for.
   */
  focus?: Promise<AreaFocus | null> | null;
  /** The same for the correct area of a result; absent without one or when no focus was asked for. */
  correctFocus?: Promise<AreaFocus | null>;
  /** One view of both areas of a result (#1001). */
  bothFocus?: Promise<AreaFocus | null>;
}

/**
 * The camera flew to (or jumped to, with reduced motion) a highlighted area (#268). When even the least occluded
 * direction has something in front of the area, `occluded` is set and `occluders` names those meshes (a host may make
 * them transparent; the viewer itself does not).
 */
export interface AreaFocusInfo {
  modelId: string;
  textureId: string;
  color: string;
  occluded: boolean;
  /** Share of the sample rays to the area that are blocked, 0–1. */
  occlusion: number;
  occluders: string[];
}

/** A colour picked on the model (click on the texture): the area is the part of the texture with this colour. */
export interface AreaPick {
  modelId: string;
  /** Texture the colour was read from; `null` = main texture. */
  textureId: string | null;
  /** `#rrggbb` */
  color: string;
  questionId: string | null;
  /** Texture coordinates (u, v) of the click, 0–1 (AN-7, ADR 0008 R81: learning analytics keeps it on a 1/256 grid). */
  uv?: readonly [number, number];
}

/** An area the host offers for picking (#480): the areas texture it belongs to and its colour there. */
export interface PickArea {
  textureId: string;
  /** `#rrggbb` */
  color: string;
}

/**
 * How the scene reports to its host. Replaces the Vaadin `$server` callbacks of the old system (`getToken`,
 * `doingActions`/`finishedActions`, `loadingProgress`, `onColorPicked`).
 */
export interface SceneCallbacks {
  /**
   * The host handles every failure itself (`onError` of the controller) and wants no `console.error` for it: failed
   * downloads and parses are logged at debug level (the landing page's stage, #295). Default: errors, as before.
   */
  quietErrors?: boolean;
  /** A highlight computes no camera focus: the host frames the model itself (the landing page's stage, #611). */
  noAreaFocus?: boolean;
  /**
   * The controls of the landing page's stage (`createStageControl`). The stage passes them in, so their code is loaded
   * with it and not with every scene.
   */
  createStage?: typeof createStageControl;
  /** Access token for downloads; `null`/empty = no `Authorization` header. */
  getToken?: () => Promise<string | null> | string | null;
  /** `description` of the running operation, `null` when the scene is idle. */
  onBusyChange?: (description: string | null) => void;
  onProgress?: ProgressCallback;
  onAreaPicked?: (pick: AreaPick) => void;
  /**
   * The areas the host offers now (#480). While the main texture is shown, a click reads the colour from their areas
   * textures (the chapter reader offers areas before any is selected); none = a click on the main texture picks nothing.
   */
  getPickAreas?: () => readonly PickArea[];
  /** The model was added to the scene and its first frame drawn (perf mark `mish:model-rendered` is set too). */
  onModelRendered?: (modelId: string) => void;
  /** The camera started towards a highlighted area (#268), with what hides it, if anything. */
  onAreaFocus?: (focus: AreaFocusInfo) => void;
  /**
   * The camera turned (VUI, the view cube follows it): its world orientation as a quaternion `[x, y, z, w]`. Reported
   * by the render loop on the first frame and then only when the orientation changed.
   */
  onCameraTurn?: (rotation: readonly [number, number, number, number]) => void;
  /**
   * Every area the host knows, of every areas texture (#455): over the main texture an areas texture is un-mixed to the
   * colours of its areas (its CSV). None for a texture (no CSV) = it cannot be shown over the main texture.
   */
  getAreas?: () => readonly PickArea[];
  /**
   * Areas textures cannot be shown over the main texture (code or coverage not loaded, shader error): as it is (#455).
   */
  onPartsAsIs?: () => void;
  /**
   * One areas texture cannot be shown over the main texture – no area colours for it, or none of `palette` (its
   * CSV's, as keyed) describe it (#455): it shows as it is, the mode stays for the others.
   */
  onPartsUnavailable?: (modelId: string, textureId: string, palette: readonly string[]) => void;
}

/**
 * Scene background: a colour (CSS colour or number); without one the stage's token colour shows through. The image
 * background is gone (#280): the picked file reached the scene as a `data:` URL fetched with the token, which the
 * release's CSP (`connect-src 'self' blob:`) refuses, so it never showed. The cube-map skybox went earlier: Three.js
 * loads cube faces through `<img>`, which cannot send `Authorization`.
 */
export type BackgroundSpec = { type: 'color'; value: string | number };

/**
 * Which texture an area highlight is drawn on: `main` (default) – the area colour blended over the main texture (models
 * detail, chapters, as the old app); `shown` (#251, a quiz question) – the shown areas texture itself, the selected
 * area kept and the rest dimmed, so the question's texture stays on screen from the first frame, never switched.
 */
export type HighlightBase = 'main' | 'shown';

/** How a highlight is drawn, besides the area and its strength. */
export interface HighlightOptions {
  /** The correct area of a result, outlined besides the selected one. */
  correct?: { textureId: string; color: string } | null;
  base?: HighlightBase;
  /** The same area drawn again: the camera stays where the user has it. */
  keepView?: boolean;
}

/**
 * How an areas texture is shown (#455): `as-is` (default) – as it is, white between the areas; `over-main` – the
 * empty surface between the areas lets the main texture show through, so the coloured areas sit on the real surface.
 * Only while an areas texture is on screen; the main texture, a highlight and the file's own map are never blended.
 */
export type PartsTextureMode = 'as-is' | 'over-main';

export interface CameraAnimation {
  active: boolean;
  start: number | null;
  duration: number;
  startPos: THREE.Vector3 | null;
  targetPos: THREE.Vector3 | null;
  controlsStartTarget: THREE.Vector3 | null;
  controlsTargetTarget: THREE.Vector3 | null;
  /** Called once when the flight arrives (not when the user interrupts it). */
  onArrive?: (() => void) | null;
}

/** A view of a model's picture (#674): where the camera stands and looks, `[x, y, z]` from the model's centre. */
export interface PictureView {
  position: [number, number, number];
  target: [number, number, number];
}

export interface PictureOptions {
  /** `null` (default): the automatic picture. `'shown'`: as the camera looks now. Or a view a picture came with. */
  view?: PictureView | 'shown' | null;
  signal?: AbortSignal | undefined;
}

/**
 * Why there is no picture: no model on screen; its main texture did not load; the graphics context is lost; the model,
 * its files or the viewer changed meanwhile; `signal`; over the size limit; nothing to see or another failure.
 */
export type PictureError = 'no-model' | 'texture' | 'context-lost' | 'stale' | 'aborted' | 'too-large' | 'failed';

export type PictureResult =
  | {
      /** WebP or PNG (`picture.type`), 780 × 540, at most 1,000,000 bytes, transparent around the model. */
      picture: Blob;
      /** `null` = automatic. */
      view: PictureView | null;
      /** The URLs of the files it was drawn from, and the `version` the host gave that model. */
      files: { model: string; mainTexture: string | null; version: string | number | null };
    }
  | { error: PictureError };
