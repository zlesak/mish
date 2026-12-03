import type * as THREE from 'three';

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
  maskCenter?: THREE.Vector3 | null;
}

/** A colour picked on the model (click on the texture): the area is the part of the texture with this colour. */
export interface AreaPick {
  modelId: string;
  /** Texture the colour was read from; `null` = main texture. */
  textureId: string | null;
  /** `#rrggbb` */
  color: string;
  questionId: string | null;
}

/**
 * How the scene reports to its host. Replaces the Vaadin `$server` callbacks of the old system (`getToken`,
 * `doingActions`/`finishedActions`, `loadingProgress`, `onColorPicked`).
 */
export interface SceneCallbacks {
  /** Access token for downloads; `null`/empty = no `Authorization` header. */
  getToken?: () => Promise<string | null> | string | null;
  /** `description` of the running operation, `null` when the scene is idle. */
  onBusyChange?: (description: string | null) => void;
  onProgress?: ProgressCallback;
  onAreaPicked?: (pick: AreaPick) => void;
  /** The model was added to the scene and its first frame drawn (perf mark `mish:model-rendered` is set too). */
  onModelRendered?: (modelId: string) => void;
}

/**
 * Scene background: a colour (CSS colour or number) or an image URL (downloaded with `fetch` and the token, R16). The
 * old cube-map skybox is gone: Three.js loads cube faces through `<img>`, which cannot send `Authorization`.
 */
export type BackgroundSpec = { type: 'color'; value: string | number } | { type: 'image'; value: string };

/**
 * Which texture an area highlight is drawn on: `main` (default) – the area colour blended over the main texture (models
 * detail, chapters, as the old app); `shown` (#251, a quiz question) – the shown areas texture itself, the selected
 * area kept and the rest dimmed, so the question's texture stays on screen from the first frame, never switched.
 */
export type HighlightBase = 'main' | 'shown';

export interface CameraAnimation {
  active: boolean;
  start: number | null;
  duration: number;
  startPos: THREE.Vector3 | null;
  targetPos: THREE.Vector3 | null;
  controlsStartTarget: THREE.Vector3 | null;
  controlsTargetTarget: THREE.Vector3 | null;
}
