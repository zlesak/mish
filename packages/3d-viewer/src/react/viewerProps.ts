import type { ReactNode, Ref } from 'react';
import type { AreaPick, HighlightBase, PictureOptions, PictureResult, PictureView } from '../scene/types';
import type { ViewerModel } from '../scene/ViewerController';
import type { AreaLabels, QuizArea, ViewerArea } from './areas';
import type { ViewOrientation } from './cubeGeometry';
import type { TextureChoice } from './TextureList';

/** What both modes of the viewer take. */
interface ViewerProps {
  /** Models of the page (e.g. of a chapter); downloaded only when shown. */
  models: readonly ViewerModel[];
  /** The model on screen; `null` = none. */
  activeModelId: string | null;
  /**
   * Other texture shown instead of the main texture; `null` = main texture. It also decides which areas the area
   * combobox offers (#243): with a texture switch (`null` or an id) only the areas of the shown texture – the main
   * texture normally has none, the areas belong to the other texture whose CSV names them – and switching to another
   * texture drops a selection of the previous one. Absent = the host has no texture switch (a chapter): every area is
   * offered and a selected area is highlighted on the main texture.
   */
  activeTextureId?: string | null;
  /** Access token for downloads (R16: sent as `Authorization: Bearer`, never in the URL). */
  getToken?: () => Promise<string | null> | string | null;
  onModelRendered?: (modelId: string) => void;
  onError?: (error: unknown) => void;
  /** WebGL 2 probe; replaceable in tests and stories. */
  detectWebGL2?: () => boolean;
  /**
   * The active model is not available (#50): its model file answered 404/410
   * (a draft for a student, deleted, files replaced by a newer version: the host's detail is stale), or the model is
   * missing from `models`. The viewer shows "Model teď není dostupný" instead of an error (a texture that fails leaves the
   * model on screen and is an error of its own). A file of another model in
   * `models` failing does not affect the model on screen; that model shows the state once it is active.
   */
  onUnavailable?: (modelId: string) => void;
  /**
   * What the host offers beside the stage in full screen (#613: a quiz's letters), where the rest of the page is out of
   * reach. Rendered only there, in a column (in an upright window a row under the stage) that scrolls by itself. The
   * host keeps one copy: it takes its own out while `onFullscreenChange` says full screen.
   */
  fullscreenContent?: ReactNode;
  /** The stage went to full screen (`true`) or left it (`false`, also when the viewer goes away there). */
  onFullscreenChange?: (active: boolean) => void;
  /**
   * The correct area of a result (#40): outlined (dashed black and white line plus hatching, so it is visible without
   * colour) on the model and named under the scene. Pass it only when the result may show the answer (R47); the
   * viewer holds nothing else of the key.
   */
  correctArea?: { textureId: string; color: string } | null;
  /** Imperative API for the host, e.g. links in the chapter text (#48). */
  ref?: Ref<ModelViewerHandle>;
}

/** The viewer for looking at a model: areas by their names. The quiz editor is this mode too: its author sees names. */
export interface ExploreViewerProps extends ViewerProps {
  mode?: 'explore';
  /**
   * Textures the user can switch between: the main one (`id: null`) and other textures, with their names. With
   * more than one, the panel of the scene has the texture combobox above the list of areas (in the scene, so also in
   * fullscreen), each name followed by the number of its areas; a choice calls `onTextureChange` and the host passes the new `activeTextureId`. Hosts without a
   * texture switch (a chapter, a quiz) pass nothing. With the main texture and an areas texture among them, "Vzhled"
   * offers "Textura oblastí" (#455, MOD-035): an areas texture as it is, or over the main texture (never in a quiz).
   */
  textures?: readonly TextureChoice[];
  onTextureChange?: (textureId: string | null) => void;
  /** Areas of the model (all textures); the viewer offers those of the shown texture (`activeTextureId`). */
  areas?: readonly ViewerArea[];
  /**
   * Highlighted area. Leave `undefined` to let the viewer keep the selection itself (uncontrolled); pass a value or
   * `null` to control it.
   */
  highlightedArea?: ViewerArea | null;
  /**
   * The user selected an area: in the combobox, or by clicking its colour on the model (`pick` then set); `null` =
   * cleared in the combobox (or the texture of the selection was switched away). A click is a pick only without a
   * drag (rotating the model never changes the selection, #242), and a click on a colour that is no area of the shown
   * texture (or outside the model) keeps the selection and does not fire this. Switching `activeModelId` drops the
   * viewer's own selection and fires `null` once (#476) — only when uncontrolled and only in the WebGL scene; the
   * fallback without WebGL 2 clears silently and controlled hosts are never told.
   */
  onAreaSelect?: (area: ViewerArea | null, pick?: AreaPick) => void;
  /**
   * The list of areas in the panel "Textura a oblasti" (#243, #668): on a wide screen beside the model, on a phone
   * below it behind its button. `shown` (default): the panel is open from the start on a wide screen (the page of a
   * model). `collapsible`: closed from the start (a chapter, where the text comes first). `hidden`: no list, for a
   * host with its own control of the same selection (the quiz editor) – the row of the selection, without "Zrušit
   * výběr oblasti", stays.
   */
  areaList?: 'shown' | 'collapsible' | 'hidden';
  /**
   * Where a highlight is drawn (#251): `main` (default) – the area colour over the main texture (models detail,
   * chapters); `shown` – on the shown areas texture itself (a question in the quiz editor, always so in a quiz: the
   * texture stays on screen from the first frame and is never switched to the main one), the selected area kept and the
   * other pixels dimmed. A legend under the scene says how the selection and the correct area look.
   */
  highlightOn?: HighlightBase;
  /**
   * Area callouts (#286, default `false`): for each named area of the shown texture a point on the model's surface, a
   * short vertical line and a chip with the area's name right at its end (the look of the landing page's stage, #302), switched on and off by the "Popisky oblastí" button (key L) in the
   * scene, the choice remembered in the browser (`mish.viewer.callouts`, off by default). For the models detail and the
   * chapter reader only: never in a quiz or with `highlightOn: 'shown'` (the question's editor), where the viewer
   * computes no anchors and shows no button, whatever this says. Without WebGL 2 or after a scene error there are none
   * either.
   */
  areaCallouts?: boolean;
  /** Name of the model, part of the scene's accessible name. */
  modelName?: string;
  /** Picture shown when the scene cannot run (no WebGL 2), with its text alternative. */
  poster?: { src: string; alt: string };
  /**
   * The model's orientation (#290, #296): which of its axes is the front and which the up. With it the view cube names
   * its 26 views by Latin anatomical directions (Anterior, Cranioanterior …) beside the axis; without it by axes only.
   */
  orientation?: ViewOrientation;
}

/**
 * The viewer of a student's quiz question and of its result (#41, #546): areas by their letters only. The viewer shows
 * and announces `area.letter`, never a name; the area keeps its own control in the host (no list, `highlightOn`
 * `shown`), and there are no callouts and no texture switch. Nothing may name the model or its sides either: no
 * `modelName`, anatomical directions (`orientation`) or poster.
 */
export interface QuizViewerProps extends ViewerProps {
  mode: 'quiz';
  /** The question's areas as the attempt has them (`fromQuizModel`). Anything else on them is dropped. */
  areas?: readonly QuizArea[];
  /** The student's answer. */
  highlightedArea?: QuizArea | null;
  /** The student clicked an area on the model. */
  onAreaSelect?: (area: QuizArea | null, pick?: AreaPick) => void;
  areaList?: never;
  highlightOn?: never;
  areaCallouts?: never;
  textures?: never;
  onTextureChange?: never;
  modelName?: never;
  orientation?: never;
  poster?: never;
}

export type ModelViewerProps = ExploreViewerProps | QuizViewerProps;

/** What the viewer works with: a mode spelled out. */
export type ViewerSettings = Omit<ExploreViewerProps, 'mode'> & { areaLabels: AreaLabels };

/** No more of an area than a quiz may give, as a `QuizArea` again for `onAreaSelect`. */
const quizAreaOnly = ({ textureId, color, letter }: QuizArea): ViewerArea =>
  ({ textureId, color, letter, quizArea: true }) satisfies QuizArea as object as ViewerArea;

/**
 * The quiz mode overrides whatever else arrives with it (a spread, a remote built without these types), so no name
 * reaches the page or `onAreaSelect`.
 */
export function settingsOf(props: ModelViewerProps): ViewerSettings {
  if (props.mode !== 'quiz') return { ...props, areaLabels: 'names' };
  return {
    ...props,
    areas: (props.areas ?? []).map(quizAreaOnly),
    // `undefined` and `null` differ: the selection is the viewer's own, or there is none.
    highlightedArea: props.highlightedArea && quizAreaOnly(props.highlightedArea),
    onAreaSelect: props.onAreaSelect as ExploreViewerProps['onAreaSelect'],
    areaLabels: 'letters',
    areaList: 'hidden',
    highlightOn: 'shown',
    areaCallouts: false,
    textures: [],
    onTextureChange: undefined,
    modelName: undefined,
    orientation: undefined,
    poster: undefined,
  };
}

/** What the host can do with a mounted viewer. */
export interface ModelViewerHandle {
  /**
   * Highlights an area from outside (a link to an area in the chapter text, #48) exactly like selecting it in the area
   * list: the colour is matched to the area with the mask tolerance and the area's own colour is used, the selection
   * is announced and `onAreaSelect` fires. Returns `true` when the area was highlighted now. `false`: `modelId` is not
   * the active model yet – the request waits until the host makes it active (a later request replaces it) – or the
   * texture or colour matches no area in `areas`, which is a no-op with a console warning in development.
   */
  highlightArea(modelId: string, textureId: string, color: string): boolean;
  /**
   * Flies the camera back to the selected area ("Zaměřit oblast", #268) – the same focus selecting it, a chapter's area
   * link or a quiz texture question flies to. Resolves `false` when no area is selected or it has no focus (and
   * always without WebGL 2). Always present on the viewer; optional in the type so hosts' test stand-ins of the
   * handle need not implement it.
   */
  focusSelectedArea?(): Promise<boolean>;
  /** Clears the selection and shows the whole model (the default view): a subchapter without an area (#615). */
  showWholeModel?(): void;
  /**
   * A picture of the model on screen for the lists (#674): the automatic one, the view now or a saved view, without
   * any change on screen. Waits for what is loading, so give it a `signal` with a time limit. With `'shown'` a viewer
   * wider than 13:9 loses its sides in the picture (the height of the view is kept). The result says which files and
   * which `version` it shows: a file replaced at the same address is known by the version only. Optional like
   * `focusSelectedArea`.
   */
  takePicture?(options?: PictureOptions): Promise<PictureResult>;
  /** Looks from the view a picture came with (#674), so that it can be adjusted. Optional like `focusSelectedArea`. */
  showView?(view: PictureView): void;
}
