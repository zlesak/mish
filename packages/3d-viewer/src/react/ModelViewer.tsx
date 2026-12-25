import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import {
  ARIA_SHORTCUTS,
  shortcutFor,
  type CameraActions,
  type CameraCommand,
  type ViewPreset,
} from '../scene/CameraActions';
import { DownloadError } from '../scene/download';
import { ViewerController, type ViewerModel } from '../scene/ViewerController';
import type { ViewPose } from '../scene/ThreeJSScene';
import type {
  AreaPick,
  BackgroundSpec,
  HighlightBase,
  LoadPhase,
  PartsTextureMode,
  PictureOptions,
  PictureResult,
} from '../scene/types';
import { AppearancePanel, type AppearancePanelHandle } from './AppearancePanel';
import { AreaCallouts, calloutsAllowed, readCalloutsPreference, writeCalloutsPreference } from './AreaCallouts';
import { partsTextureAllowed, readPartsTexturePreference, writePartsTexturePreference } from './partsTexture';
import { focusSelectedArea } from './focusArea';
import { useFullscreen } from './fullscreen';
import {
  areaName,
  areaText,
  calloutAreas,
  findArea,
  offeredAreas,
  offeringTexture,
  visibleAreas,
  type AreaLabels,
  type QuizArea,
  type ViewerArea,
} from './areas';
import type { TextureChoice } from './TextureList';
import { SelectionRow } from './SelectionRow';
import { AreasContent, TextureContent } from './SpecimenContent';
import { SpecimenPanel, type SpecimenPanelHandle } from './SpecimenPanel';
import { selectionTexture, specimen } from './specimen';
import { NARROW, useMediaQuery } from './useMediaQuery';
import type { ViewOrientation } from './cubeGeometry';
import { ViewCube, type ViewCubeHandle } from './ViewCube';
import { ViewerControls } from './ViewerControls';
import { ViewerErrorBoundary } from './ViewerErrorBoundary';
import { railHoldsBoth, stageIsWide, useRailRoom } from './railRoom';
import { reportLoadFailure, reportViewerFailure, watchContextLoss } from './reportFailure';
import { isWebGL2Available } from './webgl';
import styles from './ModelViewer.module.css';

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
   * Textures the user can switch between (VUI): the main one (`id: null`) and other textures, with their names. With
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
type ViewerSettings = Omit<ExploreViewerProps, 'mode'> & { areaLabels: AreaLabels };

/** No more of an area than a quiz may give, as a `QuizArea` again for `onAreaSelect`. */
const quizAreaOnly = ({ textureId, color, letter }: QuizArea): ViewerArea =>
  ({ textureId, color, letter, quizArea: true }) satisfies QuizArea as object as ViewerArea;

/**
 * The quiz mode overrides whatever else arrives with it (a spread, a remote built without these types), so no name
 * reaches the page or `onAreaSelect`.
 */
function settingsOf(props: ModelViewerProps): ViewerSettings {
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
}

type Failure = { kind: 'unavailable' | 'error'; entry: string };
const textureUrls = (model: ViewerModel | undefined) =>
  [model?.mainTextureUrl, ...(model?.textures ?? []).map((texture) => texture.url)].filter((url) => !!url) as string[];
const entryKey = (model: ViewerModel | undefined) => (model ? `${model.url} ${model.version ?? ''}` : '');

/** A 404/410 of a model file: the model is not available (any more), not a failure of the viewer. */
export const isModelUnavailable = (error: unknown): boolean =>
  error instanceof DownloadError && (error.status === 404 || error.status === 410);

/**
 * The area a request from outside means: a known area of that texture (colour tolerance as for clicks), or `null` for
 * an unknown texture or colour – a no-op with a warning in development (DEVCR-M2-6 N4), e.g. a link to an area whose
 * CSV row was removed in a newer version of the model.
 */
function resolveArea(areas: readonly ViewerArea[], request: { modelId: string; textureId: string; color: string }) {
  const area = findArea(areas, request.textureId, request.color) ?? null;
  if (!area && process.env.NODE_ENV !== 'production') {
    console.warn('@mish/3d-viewer highlightArea: no such area, nothing highlighted', request);
  }
  return area;
}

/** Fields that keep their own keys (text, sliders, selects, editable content): no viewer shortcut there. */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])') !== null
  );
}

/** `aria-keyshortcuts` of the canvas: every key it handles; L (callouts, #286) only where callouts are offered. */
function canvasShortcuts(callouts: boolean): string {
  const { callouts: calloutsKey, ...rest } = ARIA_SHORTCUTS;
  return Object.values(callouts ? { ...rest, callouts: calloutsKey } : rest).join(' ');
}

/** No callback of a disposed scene reaches the component, which a retry keeps (#720). */
function whileLive<T extends object>(live: () => boolean, callbacks: T): T {
  return Object.fromEntries(
    Object.entries(callbacks).map(([name, call]) => [
      name,
      (...args: unknown[]) => (live() ? (call as (...a: unknown[]) => unknown)(...args) : undefined),
    ]),
  ) as T;
}

/** The overlays of the stage in the order they are read and reached: what lies below the model on a phone last. */
function arrange(narrow: boolean, parts: { rail: ReactNode; cube: ReactNode; row: ReactNode }): ReactNode[] {
  return narrow ? [parts.cube, parts.row, parts.rail] : [parts.rail, parts.cube, parts.row];
}

/** How long a lost WebGL context may take to come back by itself before the viewer says so (#720). */
const CONTEXT_WAIT_MS = 1_000;

type Status = 'starting' | 'idle' | 'loading' | 'cancelled' | 'error';
type Progress = { percent: number; phase: LoadPhase };

/**
 * The 3D scene as a React component (#20): props in, events out, instead of the old Vaadin server calls. Keyboard
 * controls on the canvas (`role="application"`, named, described by the key hint), a control panel, the area list as
 * the keyboard alternative of clicking, load progress with cancel, an error state and a fallback without WebGL 2.
 */
export function ModelViewer(props: ModelViewerProps) {
  const settings = settingsOf(props);
  // A quiz question shows its own texture (`highlightOn` `shown`): another one is another scene, so the previous
  // question's colours and outline never stand for it, also while loading or after a cancel.
  return <Viewer key={settings.highlightOn === 'shown' ? settings.activeTextureId : ''} {...settings} />;
}

function Viewer(props: ViewerSettings) {
  const { detectWebGL2 = isWebGL2Available } = props;
  const [webgl2] = useState(() => detectWebGL2());
  const [attempt, setAttempt] = useState(0);
  /** The viewer's own selection at a retry: the new scene highlights the area chosen meanwhile. */
  const [kept, setKept] = useState<ViewerArea | null>(null);
  const retry = useCallback((area: ViewerArea | null = null) => {
    setKept(area);
    setAttempt((n) => n + 1);
  }, []);
  const noWebglReportedRef = useRef(false);
  useEffect(() => {
    if (webgl2 || noWebglReportedRef.current) return;
    noWebglReportedRef.current = true;
    reportViewerFailure('webgl-unavailable');
  }, [webgl2]);

  if (!webgl2) return <ViewerFallback {...props} />;
  return (
    <ViewerErrorBoundary
      onError={props.onError}
      fallback={(reset) => (
        <ViewerFailed
          onRetry={() => {
            retry();
            reset();
          }}
        />
      )}
    >
      {/* After a retry the new scene takes the focus, so a keyboard user is not dropped to <body>. */}
      <ViewerScene
        key={attempt}
        {...props}
        initialSelected={kept}
        onRetry={retry}
        detectWebGL2={detectWebGL2}
        focusOnStart={attempt > 0}
      />
    </ViewerErrorBoundary>
  );
}

function ViewerFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('viewer');
  return (
    <div className={styles.viewer} data-viewer-state="error">
      <Notification
        tone="danger"
        title={t('error.title')}
        action={
          <Button variant="secondary" onPress={onRetry}>
            {t('error.retry')}
          </Button>
        }
      >
        {t('error.body')}
      </Notification>
    </div>
  );
}

/**
 * The drop of the own selection on another model or area texture, a second time as an update of its own: the one made
 * while rendering does not last. An area set again as it already is (a pressed link to the selected area) can stay
 * queued in React, and is then replayed over that drop, with or without a transition (#476).
 */
function useDropForGood(
  modelId: string | null | undefined,
  textureId: string | null | undefined,
  setSelected: (update: (selected: ViewerArea | null) => ViewerArea | null) => void,
) {
  const committedRef = useRef({ modelId, textureId });
  useLayoutEffect(() => {
    const before = committedRef.current;
    committedRef.current = { modelId, textureId };
    if (before.modelId !== modelId) setSelected(() => null);
    else if (before.textureId !== textureId && textureId !== undefined)
      setSelected((selected) => (selected && selected.textureId !== textureId ? null : selected));
  }, [modelId, textureId, setSelected]);
}

/** No WebGL 2: a clear message, the poster and the area list – never an empty canvas (docs/nfr.md). */
function ViewerFallback({
  areas = [],
  highlightedArea,
  onAreaSelect,
  poster,
  activeModelId,
  activeTextureId,
  areaList,
  areaLabels = 'names',
  correctArea,
  textures = [],
  onTextureChange,
  models,
  ref,
}: ViewerSettings) {
  const { t } = useTranslation('viewer');
  const [selected, setSelected] = useState<ViewerArea | null>(null);
  // #476: another model drops the selection of the previous model's areas, as in the scene.
  const [shownModel, setShownModel] = useState(activeModelId);
  if (shownModel !== activeModelId) {
    setShownModel(activeModelId);
    setSelected(null);
  }
  const textureShown = offeringTexture(
    models.find((m) => m.id === activeModelId),
    activeTextureId,
  );
  useDropForGood(activeModelId, textureShown, setSelected);
  const current = highlightedArea !== undefined ? highlightedArea : selected;
  const { offered, choices, noNamedAreas } = specimen({
    areas,
    listHidden: areaList === 'hidden',
    offeredTexture: textureShown,
    textures,
    switching: !!onTextureChange,
  });
  const shownText = selectionTexture(current, areas, areaLabels, textureShown);
  const root = useRef<HTMLDivElement>(null);
  const focusList = () => root.current?.querySelector<HTMLInputElement>('[data-area-search]')?.focus();
  const choose = (area: ViewerArea | null) => {
    setSelected(area);
    onAreaSelect?.(area);
  };
  useImperativeHandle(
    ref,
    () => ({
      highlightArea(modelId, textureId, color) {
        if (modelId !== activeModelId) return false;
        const area = resolveArea(visibleAreas(areas, areaLabels), { modelId, textureId, color });
        if (!area) return false;
        setSelected(area);
        onAreaSelect?.(area);
        return true;
      },
      focusSelectedArea: () => Promise.resolve(false),
      takePicture: () => Promise.resolve({ error: 'no-model' as const }),
      showWholeModel() {
        setSelected(null);
        onAreaSelect?.(null);
      },
    }),
    [activeModelId, areas, areaLabels, onAreaSelect],
  );
  return (
    <div ref={root} className={styles.viewer} data-viewer-state="fallback">
      <Notification tone="warning" live="polite" title={t('fallback.title')}>
        {areaList === 'hidden' ? t('fallback.bodyNoList') : t('fallback.body')}
      </Notification>
      {poster ? <img className={styles.poster} src={poster.src} alt={poster.alt} /> : null}
      {choices && onTextureChange ? (
        <TextureContent
          texture={{
            choices,
            activeId: activeTextureId ?? null,
            onSelect: onTextureChange,
            selectionReturnsTo: null,
          }}
        />
      ) : null}
      <AreasContent
        areas={offered.length > 0 ? { areas: offered, selected: current ?? null, onSelect: choose } : undefined}
        noNamedAreas={noNamedAreas}
      />
      <SelectionRow
        text={selectedText(current, shownText ? [] : offeredAreas(areas, textureShown), areaLabels, t)}
        color={current?.color}
        textureName={shownText}
        {...(areaList === 'hidden'
          ? {}
          : {
              onClear: () => {
                focusList();
                choose(null);
              },
            })}
        onFocusLost={focusList}
      />
      <CorrectAreaNote areas={areas} correctArea={correctArea} areaLabels={areaLabels} onModel={false} />
    </div>
  );
}

type Translate = ReturnType<typeof useTranslation>['t'];

/** "Vybraná oblast: …" in the mode's words; letters mode never reads `label`. */
function selectedText(
  area: ViewerArea | null | undefined,
  offered: readonly ViewerArea[],
  mode: AreaLabels,
  t: Translate,
): string | null {
  if (!area) return null;
  if (mode === 'letters') return area.letter ? t('areas.selectedLetter', { letter: area.letter }) : null;
  return area.label ? t('areas.selected', { name: areaName(area, offered, t) }) : null;
}

/** The correct area in words, so a result does not rest on the outline alone (#40). */
function CorrectAreaNote({
  areas,
  correctArea,
  areaLabels,
  onModel = true,
  failed = false,
}: {
  areas: readonly ViewerArea[];
  correctArea: ModelViewerProps['correctArea'];
  areaLabels: AreaLabels;
  /** The scene draws the outline (not the no-WebGL fallback): the legend says how it looks. */
  onModel?: boolean;
  /** The highlight could not be drawn, the outline with it. */
  failed?: boolean;
}) {
  const { t } = useTranslation('viewer');
  const area = correctArea ? findArea(visibleAreas(areas, areaLabels), correctArea.textureId, correctArea.color) : null;
  const text = area ? areaText(area, areaLabels) : '';
  return text ? (
    <p className={styles.correctNote} data-testid="correct-area">
      {failed
        ? `${t('areas.correct', { name: text })} ${t('areas.highlightFailed')}`
        : onModel
          ? `${t('areas.correct', { name: text })} ${t('areas.legendCorrect')}`
          : t('areas.correct', { name: text })}
    </p>
  ) : null;
}

/** How the selection looks when it is drawn on the areas texture (#251): the shape alone does not say it. */
function SelectionLegend({ shown, selected }: { shown: boolean; selected: boolean }) {
  const { t } = useTranslation('viewer');
  return shown && selected ? (
    <p className={styles.hint} data-testid="selection-legend">
      {t('areas.legendSelected')}
    </p>
  ) : null;
}

/** #455: one areas texture of one model with the colours of its CSV (an edited CSV is another key). */
const partsKey = (modelId: string, textureId: string, palette: readonly string[]) =>
  `${modelId}\n${textureId}\n${String(palette)}`;

function ViewerScene(
  props: ViewerSettings & {
    initialSelected: ViewerArea | null;
    onRetry: (selected: ViewerArea | null) => void;
    detectWebGL2: () => boolean;
    focusOnStart: boolean;
  },
) {
  const {
    models,
    activeModelId,
    activeTextureId = null,
    areas = [],
    highlightedArea,
    modelName,
    areaLabels = 'names',
    correctArea,
    highlightOn = 'main',
    orientation,
    areaCallouts,
    textures = [],
    onTextureChange,
    initialSelected,
    onRetry,
    detectWebGL2,
    ref,
  } = props;
  const { t } = useTranslation('viewer');
  const hintId = useId();
  const canvasHostRef = useRef<HTMLDivElement>(null);
  // Fullscreen takes the stage with the hint and the viewer's notices (one element each, never remounted on a toggle).
  const fullscreenRef = useRef<HTMLDivElement>(null);
  // An Escape from anywhere closes the panel "Textura a oblasti" before it leaves the full screen (#668).
  const fullscreen = useFullscreen(
    fullscreenRef,
    // Not while the tools are shut off (a failed or missing model): there is no panel to close.
    () => !railRef.current?.hasAttribute('inert') && !!panelRef.current?.close(),
  );
  // The same element as state: the control help's panel is rendered into it (#452), so it shows in native fullscreen.
  const [fullscreenRoot, setFullscreenRoot] = useState<HTMLDivElement | null>(null);
  const attachFullscreenRoot = useCallback((element: HTMLDivElement | null) => {
    fullscreenRef.current = element;
    setFullscreenRoot(element);
  }, []);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const noticesRef = useRef<HTMLDivElement>(null);
  const noModelRef = useRef(false);
  /** The element of the viewer that has the focus (#614). */
  const focusedRef = useRef<Element | null>(null);
  const latestRef = useRef(props);
  const [controller, setController] = useState<ViewerController | null>(null);
  const [actions, setActions] = useState<CameraActions | null>(null);
  const [status, setStatus] = useState<Status>('starting');
  /** #720: the WebGL context is gone and has not come back. */
  const [contextLost, setContextLost] = useState(false);
  /** Retries that got no context: the lost state stays, and each one is said. */
  const [refused, setRefused] = useState(0);
  /**
   * A retry after a lost context makes only the canvas and its scene again: full screen, "Vzhled" and the choice stay.
   */
  const [run, setRun] = useState(0);
  /** Where the camera was on the model drawn last: the scene of a retry looks from there, once. */
  const viewRef = useRef<{ modelId: string; view: ViewPose } | null>(null);
  const restoredRef = useRef<ViewerController | null>(null);
  const focusRetriedRef = useRef(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [renderedModelId, setRenderedModelId] = useState<string | null>(null);
  /** The file (`entryKey`) of the model drawn last: a failed texture leaves it on screen (#614). */
  const [drawn, setDrawn] = useState<string>();
  const [selected, setSelected] = useState(initialSelected);
  const [unmatchedPick, setUnmatchedPick] = useState(false);
  const [maskOpacity, setMaskOpacity] = useState(0.5);
  /** The chosen background, for the scene of a retry. */
  const backgroundRef = useRef<BackgroundSpec | null>(null);
  const opacityRef = useRef(maskOpacity);
  useEffect(() => {
    opacityRef.current = maskOpacity;
  });
  /** #455: how areas textures are shown (MOD-035), remembered in the browser. */
  const [partsMode, setPartsMode] = useState<PartsTextureMode>(readPartsTexturePreference);
  /** Over the main texture could not be shown at all this time (a shader error, code not loaded): until chosen again. */
  const [partsFailed, setPartsFailed] = useState(false);
  /** The areas textures (model, texture) whose CSV does not describe them, found by the keying, for this visit. */
  const [partsUnavailable, setPartsUnavailable] = useState<ReadonlySet<string>>(() => new Set());
  /** The view cube follows the camera (VUI): the scene's turns go straight to the cube, which writes its transform. */
  const cubeRef = useRef<ViewCubeHandle>(null);
  const panelRef = useRef<SpecimenPanelHandle>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const narrow = useMediaQuery(NARROW);
  const railRef = useRef<HTMLDivElement>(null);
  const appearanceRef = useRef<AppearancePanelHandle>(null);
  const [stageWide, setStageWide] = useState(() => typeof ResizeObserver === 'undefined');
  /** Whether the panel and an open "Vzhled" may stay open together: never on a phone, else by the rail's height. */
  const holdsBoth = () => !narrow && (!railRef.current || railHoldsBoth(railRef.current));
  useRailRoom(railRef, narrow, (stage) => {
    setStageWide(stageIsWide(stage));
    // The stage shrank under the two: one of them goes, never the one with the focus.
    if (narrow || !appearanceRef.current?.isOpen() || !panelRef.current?.shown() || holdsBoth()) return;
    if (appearanceRef.current.hasFocus()) panelRef.current.close();
    else appearanceRef.current.close();
  });
  // Crossing the phone's width moves and swaps parts of the stage: what had the focus keeps it (read before the commit).
  const [laidOut, setLaidOut] = useState<{ narrow: boolean; focus: Element | null }>({ narrow, focus: null });
  if (laidOut.narrow !== narrow) setLaidOut({ narrow, focus: document.activeElement });
  useLayoutEffect(() => {
    const focus = laidOut.focus as HTMLElement | null;
    if (!focus || focus === document.body || !railRef.current || document.activeElement === focus) return;
    if (focus.isConnected && !focus.closest('[hidden]')) focus.focus({ preventScroll: true });
    else {
      railRef.current.querySelector<HTMLElement>('[data-panel-toggle] button')?.focus({ preventScroll: true });
    }
  }, [laidOut]);
  // Both may be open beside the model; below it, on a phone, only one of them stays: a part of the panel is open there
  // only with the focus in it.
  useLayoutEffect(() => {
    const appearance = appearanceRef.current;
    if (!laidOut.focus || !narrow || !appearance?.isOpen() || !panelRef.current?.shown()) return;
    appearance.close();
  }, [laidOut, narrow]);
  /** A highlight requested from outside for a model that is not active yet (#48). */
  const pendingHighlightRef = useRef<{ modelId: string; textureId: string; color: string } | null>(null);
  const activeMissing = !!activeModelId && !models.some((m) => m.id === activeModelId);
  /**
   * Failed loads per model (DEVCR-M2-6 F1): every model in `models` is loaded, so a failure belongs to its own model and
   * shows only while that model is active, and only for the version (URL + `version`) that failed.
   */
  const [failures, setFailures] = useState<ReadonlyMap<string, Failure>>(() => new Map());
  /** Addresses of the textures that failed and have not loaded since. */
  const [lostTextures, setLostTextures] = useState<ReadonlySet<string>>(() => new Set());

  /** The highlight (the selected and the correct area) that could not be drawn; the model is as it was. */
  const [failedHighlight, setFailedHighlight] = useState<string | null>(null);
  /** Draws an area again if it could not be drawn; `true` when it does. */
  const retryRef = useRef<((area: ViewerArea) => boolean) | null>(null);

  /** Addresses of the textures in the scene. */
  const [textureSet, setTextureSet] = useState<ReadonlySet<string>>(() => new Set());
  /** The textures a cancel left out. */
  const [cut, setCut] = useState<readonly string[]>([]);
  /** The model and version the cancel was said of. */
  const [cancelledKey, setCancelledKey] = useState<string>();

  useEffect(() => {
    latestRef.current = props;
  });

  const highlight = highlightedArea !== undefined ? highlightedArea : selected;
  // Said of one highlight: another one is tried anew.
  const highlightKey = [
    highlight?.textureId,
    highlight?.color,
    props.correctArea?.textureId,
    props.correctArea?.color,
  ].join(':');
  const [triedKey, setTriedKey] = useState(highlightKey);
  if (triedKey !== highlightKey) {
    setTriedKey(highlightKey);
    setFailedHighlight(null);
  }
  const highlightFailed = failedHighlight === highlightKey;

  const selectArea = useCallback((area: ViewerArea | null, pick?: AreaPick) => {
    pendingHighlightRef.current = null;
    setSelected(area);
    if (area && retryRef.current?.(area)) setFailedHighlight(null);
    setUnmatchedPick(!area && !!pick);
    latestRef.current.onAreaSelect?.(area, pick);
  }, []);

  const label = modelName ? t('scene.labelWithName', { name: modelName }) : t('scene.label');
  const labelRef = useRef(label);

  // One controller, WebGL context and <canvas> per run of this effect; cleanup – leaving the page – cancels downloads
  // (R16 / #20) and forces the context loss. The canvas is created here, not rendered by React: when React runs the
  // effect again on the same DOM (<Activity> shown again, StrictMode), a canvas whose context was lost cannot get a
  // new one (DEVCR-V3 F4).
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return undefined;
    const canvas = document.createElement('canvas');
    canvas.className = styles.canvas ?? '';
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', labelRef.current);
    canvas.setAttribute('aria-describedby', hintId);
    canvas.setAttribute('aria-keyshortcuts', canvasShortcuts(false));
    canvas.tabIndex = 0;
    host.append(canvas);
    canvasRef.current = canvas;
    if (latestRef.current.focusOnStart || focusRetriedRef.current) canvas.focus();
    focusRetriedRef.current = false;
    const unwatchContext = watchContextLoss(canvas);
    // #720: three keeps the context restorable and draws again when it is back; here only what the user is told.
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const onLost = () => {
      waiting = setTimeout(() => setContextLost(true), CONTEXT_WAIT_MS);
    };
    const onRestored = () => {
      clearTimeout(waiting);
      setContextLost(false);
      setRefused(0);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    // One failure, one report: the first of each model (`entryKey`); a failure of the whole scene (`''`) covers all
    // that follows. The late failure of a cancelled load (`stale`: that model or version is not shown any more) covers
    // nothing. Nothing once the viewer is disposed. A retry is a new run of this effect.
    const reported = new Set<string>();
    let disposed = false;
    const report = (error: unknown, entry: string, stale?: boolean) => {
      if (disposed || reported.has('') || reported.has(entry)) return;
      if (!stale) reported.add(entry);
      reportLoadFailure(error);
    };
    const callbacks: ConstructorParameters<typeof ViewerController>[0] = {
      getToken: () => latestRef.current.getToken?.() ?? null,
      onProgress: (percent, phase) => {
        if (phase === 'done' || phase === 'error') setProgress(null);
        else setProgress({ percent, phase });
      },
      onBusyChange: (description) => {
        if (description === 'show-model' || description?.startsWith('add-')) {
          // A download for the model on screen ends "cancelled"; one of a model that is not there does not.
          setStatus((s) => (s === 'error' || (s === 'cancelled' && noModelRef.current) ? s : 'loading'));
        }
        if (description === null) {
          setStatus((s) => (s === 'loading' || s === 'starting' ? 'idle' : s));
          setProgress(null);
        }
      },
      // #480: what a click on the main texture may pick – the areas offered (a chapter: all; the detail: none).
      getPickAreas: () => {
        const { areas: hostAreas = [], areaLabels: mode = 'names', ...host } = latestRef.current;
        const shown = offeringTexture(
          host.models.find((m) => m.id === host.activeModelId),
          host.activeTextureId,
        );
        return offeredAreas(visibleAreas(hostAreas, mode), shown).map(({ textureId, color }) => ({ textureId, color }));
      },
      onAreaPicked: (pick) => {
        const { areas: hostAreas = [], areaLabels: mode = 'names' } = latestRef.current;
        const area = findArea(visibleAreas(hostAreas, mode), pick.textureId, pick.color);
        // #242: only a click on an area changes the selection; another colour (a gap between areas) keeps it.
        if (area) selectArea(area, pick);
        else setUnmatchedPick(true);
      },
      onCameraTurn: (turn) => cubeRef.current?.turn(turn),
      // #455: every area (its CSV colours are what an areas texture is un-mixed to over the main texture).
      getAreas: () => latestRef.current.areas ?? [],
      // #455: over the main texture could not be shown – the choice says what the scene shows and why (the stored one
      // stays for the next visit).
      onPartsAsIs: () => {
        setPartsMode('as-is');
        setPartsFailed(true);
      },
      // #455: one areas texture cannot be shown over the main one – it alone shows as it is, the choice stays.
      onPartsUnavailable: (modelId, textureId, palette) =>
        setPartsUnavailable((known) => {
          const key = partsKey(modelId, textureId, palette);
          return known.has(key) ? known : new Set(known).add(key);
        }),
      onModelRendered: (modelId) => {
        setRenderedModelId(modelId);
        setDrawn(entryKey(latestRef.current.models.find((m) => m.id === modelId)));
        // Drawn also when cancelled while being processed.
        setStatus((s) => (s === 'cancelled' ? 'idle' : s));
        setFailures((previous) => {
          const next = new Map(previous);
          return next.delete(modelId) ? next : previous;
        });
        latestRef.current.onModelRendered?.(modelId);
      },
      onTextureLoaded: (url) => {
        setTextureSet((previous) => (previous.has(url) ? previous : new Set(previous).add(url)));
        setLostTextures((previous) => {
          const next = new Set(previous);
          return next.delete(url) ? next : previous;
        });
      },
      onError: (error, { modelId, stale, textureUrl, superseded, highlight }) => {
        if (highlight) {
          report(error, `highlight:${modelId}`, stale);
          latestRef.current.onError?.(error);
          setFailedHighlight(highlight);
          return;
        }
        const unavailable = isModelUnavailable(error);
        if (!unavailable) {
          // A model no longer in `models` has no entry: its id stands in, `''` would mean the whole scene.
          const entry = modelId ? entryKey(latestRef.current.models.find((m) => m.id === modelId)) || modelId : '';
          report(error, entry, stale);
        }
        if (superseded) return;
        // A texture's siblings may still be downloading; the progress ends when the scene is idle.
        if (!textureUrl) setProgress(null);
        // A texture that is gone leaves the model on screen, so the host hears of it; the report does not.
        if (!unavailable || textureUrl) latestRef.current.onError?.(error);
        if (textureUrl) {
          setLostTextures((previous) => new Set(previous).add(textureUrl));
          return;
        }
        // A file that turns out broken after a cancel: the error says it, not "cancelled".
        setStatus((s) => (s === 'cancelled' ? 'idle' : s));
        if (!modelId) {
          setStatus('error');
          return;
        }
        const entry = entryKey(latestRef.current.models.find((m) => m.id === modelId));
        const kind = unavailable ? 'unavailable' : 'error';
        setFailures((previous) => new Map(previous).set(modelId, { kind, entry }));
      },
    };
    const instance = new ViewerController(whileLive(() => !disposed, callbacks));
    retryRef.current = (area) => instance.retryHighlight(area.textureId, area.color);
    instance.maskOpacity = opacityRef.current;
    const ready = instance.init(canvas);
    // After `init`, which makes the scene; it is applied when that one starts.
    if (backgroundRef.current) void instance.setBackground(backgroundRef.current);
    ready.then(
      () => {
        if (disposed) return;
        setActions(instance.getCameraActions());
        setController(instance);
      },
      (error: unknown) => {
        if (disposed) return;
        setStatus('error');
        latestRef.current.onError?.(error);
      },
    );
    return () => {
      disposed = true;
      unwatchContext();
      // Before the dispose, which loses the context on purpose.
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      onRestored();
      instance.dispose();
      canvas.remove();
      if (canvasRef.current === canvas) canvasRef.current = null;
    };
  }, [selectArea, hintId, run]);

  const activeEntry = models.find((m) => m.id === activeModelId);
  const failure = activeModelId ? failures.get(activeModelId) : undefined;
  const activeFailure = failure && activeEntry && failure.entry === entryKey(activeEntry) ? failure.kind : null;
  const unavailable = activeMissing || activeFailure === 'unavailable';
  // Only a texture is missing: said once the model is drawn without it.
  const textureOnly =
    status !== 'error' && !activeFailure && textureUrls(activeEntry).some((url) => lostTextures.has(url));
  // A texture taken out of `models` leaves the scene.
  const listed = new Set(models.flatMap(textureUrls));
  if ([...textureSet].some((url) => !listed.has(url))) {
    setTextureSet(new Set([...textureSet].filter((url) => listed.has(url))));
  }
  const failed =
    !unavailable && (textureOnly ? drawn === entryKey(activeEntry) : status === 'error' || activeFailure === 'error');

  // "Cancelled" and a failed file belong to what was on screen then; another model or version, or this one asked for
  // again, is loading.
  const activeKey = `${activeModelId} ${entryKey(activeEntry)}`;
  const [shownKey, setShownKey] = useState(activeKey);
  if (shownKey !== activeKey) {
    setShownKey(activeKey);
    setCut([]);
    setFailures((previous) => {
      const next = new Map(previous);
      return next.delete(activeModelId ?? '') ? next : previous;
    });
  }
  // Asked of the state on every render, not once per switch: React can drop an update made while rendering when the
  // updates of a click (those a cancel brings) are still waiting.
  if (status === 'cancelled' && cancelledKey !== activeKey) setStatus('idle');

  // Reported for the model on screen only, with its own id.
  useEffect(() => {
    if (unavailable && activeModelId) latestRef.current.onUnavailable?.(activeModelId);
  }, [unavailable, activeModelId]);

  useImperativeHandle(
    ref,
    () => ({
      highlightArea(modelId, textureId, color) {
        if (modelId !== activeModelId) {
          pendingHighlightRef.current = { modelId, textureId, color };
          return false;
        }
        const area = resolveArea(visibleAreas(areas, areaLabels), { modelId, textureId, color });
        if (area) selectArea(area);
        return !!area;
      },
      focusSelectedArea: () => controller?.focusSelectedArea() ?? Promise.resolve(false),
      takePicture: (options) => controller?.takePicture(options) ?? Promise.resolve({ error: 'no-model' as const }),
      showWholeModel() {
        selectArea(null);
        void controller?.viewDefault();
      },
    }),
    [activeModelId, areas, areaLabels, selectArea, controller],
  );

  // The host made the model of a waiting highlight active: apply it now.
  useEffect(() => {
    const pending = pendingHighlightRef.current;
    if (!pending || pending.modelId !== activeModelId) return;
    pendingHighlightRef.current = null;
    const area = resolveArea(visibleAreas(areas, areaLabels), pending);
    if (area) selectArea(area);
  }, [activeModelId, areas, areaLabels, selectArea]);

  useEffect(() => {
    labelRef.current = label;
    canvasRef.current?.setAttribute('aria-label', label);
  }, [label]);

  // After Cancel the button that was pressed is gone: focus its successor, "Načíst znovu" (#39, DEVCR-V3 F5).
  useEffect(() => {
    if (status === 'cancelled') noticesRef.current?.querySelector('button')?.focus();
  }, [status]);

  // #243: switching to another texture drops a selection of the previous texture's areas (a host without a texture
  // switch, `activeTextureId` absent, never switches). The own state is adjusted while rendering; the host hears of it
  // after the commit, from the highlight it had before the switch.
  const textureSwitch = props.activeTextureId;
  const [shownTexture, setShownTexture] = useState(textureSwitch);
  if (shownTexture !== textureSwitch) {
    setShownTexture(textureSwitch);
    setUnmatchedPick(false);
    // Kept in the own look of a model without a main texture (#617), which offers every area.
    const shownSwitch = offeringTexture(
      models.find((m) => m.id === activeModelId),
      textureSwitch,
    );
    if (shownSwitch !== undefined && selected && selected.textureId !== shownSwitch) setSelected(null);
  }
  // #476: another model drops the own selection too – its areas and their mask textures belong to the previous model
  // (a controlled host passes the new model's area itself); the host hears of it after the commit.
  const [shownModel, setShownModel] = useState(activeModelId);
  if (shownModel !== activeModelId) {
    setShownModel(activeModelId);
    setUnmatchedPick(false);
    setSelected(null);
  }
  useDropForGood(
    activeModelId,
    offeringTexture(
      models.find((m) => m.id === activeModelId),
      textureSwitch,
    ),
    setSelected,
  );
  const committedModelRef = useRef(activeModelId);
  const committedOwnRef = useRef<ViewerArea | null>(null);
  useLayoutEffect(() => {
    const dropped = committedModelRef.current !== activeModelId && committedOwnRef.current;
    committedModelRef.current = activeModelId;
    committedOwnRef.current = highlightedArea === undefined ? selected : null;
    if (dropped) props.onAreaSelect?.(null);
  });
  // #286 callouts (MOD-024): never in a quiz – `calloutsAllowed` is the one gate, and the layer is not even mounted
  // without it, so nothing is computed, drawn, or offered (button, key, hint).
  const allowCallouts = calloutsAllowed({ areaCallouts, areaLabels, highlightOn });
  // As `offeringTexture`, written out: the compiler keeps the memo below only for a plain value.
  const ownLook = textureSwitch === null && !!activeEntry && !activeEntry.mainTextureUrl;
  const offeredTexture = ownLook ? undefined : textureSwitch;
  const calloutList = useMemo(
    () => (allowCallouts ? calloutAreas(areas, offeredTexture) : []),
    [allowCallouts, areas, offeredTexture],
  );
  // Nothing to call out on a model that is not there or failed to show (no toggle, no key, no hint).
  const calloutsAvailable = allowCallouts && calloutList.length > 0 && !unavailable && !failed;
  const [calloutsOn, setCalloutsOn] = useState(readCalloutsPreference);
  const toggleCallouts = () => {
    const next = !calloutsOn;
    setCalloutsOn(next);
    writeCalloutsPreference(next);
  };
  useEffect(() => {
    canvasRef.current?.setAttribute('aria-keyshortcuts', canvasShortcuts(calloutsAvailable));
  }, [calloutsAvailable, controller]);
  // #455 (MOD-035): the areas texture over the main one – offered with a texture switch, never in a quiz; where it is
  // not offered the scene shows areas textures as they are, whatever was remembered.
  const partsAllowed = partsTextureAllowed(props) && !!activeEntry?.mainTextureUrl;
  const changePartsMode = (mode: PartsTextureMode) => {
    setPartsMode(mode);
    setPartsFailed(false);
    writePartsTexturePreference(mode);
  };
  // The shown areas texture cannot be shown over the main one: no area of it (no CSV), or its CSV does not describe it.
  // Its choice is "as it is", the other one disabled with a note; another texture shows the remembered choice again.
  const partsColours = areas.filter((area) => area.textureId === activeTextureId).map((area) => area.color);
  const partsHere =
    activeTextureId === null ||
    (partsColours.length > 0 && !partsUnavailable.has(partsKey(activeModelId ?? '', activeTextureId, partsColours)));
  const shownPartsMode: PartsTextureMode = partsHere ? partsMode : 'as-is';
  const partsNote = !partsHere ? 'texture' : partsFailed ? 'failed' : null;
  const scenePartsMode = partsAllowed ? partsMode : 'as-is';
  // A scene starts "as-is": it hears of the mode only once it is something else (or was).
  const partsSentRef = useRef(false);
  useEffect(() => {
    if (!controller || (scenePartsMode === 'as-is' && !partsSentRef.current)) return;
    partsSentRef.current = true;
    controller.setPartsTextureMode(scenePartsMode);
  }, [controller, scenePartsMode]);

  const committedHighlightRef = useRef(highlight);
  const committedTextureRef = useRef(textureSwitch);
  useEffect(() => {
    const before = committedHighlightRef.current;
    committedHighlightRef.current = highlight;
    if (committedTextureRef.current === textureSwitch) return;
    committedTextureRef.current = textureSwitch;
    const shownSwitch = offeringTexture(
      latestRef.current.models.find((m) => m.id === latestRef.current.activeModelId),
      textureSwitch,
    );
    if (shownSwitch !== undefined && before && before.textureId !== shownSwitch) {
      pendingHighlightRef.current = null;
      latestRef.current.onAreaSelect?.(null);
    }
  }, [textureSwitch, highlight]);

  // Primitives, so a new object describing the same area does not re-apply the highlight.
  const highlightTextureId = highlight?.textureId ?? null;
  const highlightColor = highlight?.color ?? null;
  const correctTextureId = correctArea?.textureId ?? null;
  const correctColor = correctArea?.color ?? null;
  useEffect(() => {
    controller?.sync(models, {
      activeModelId,
      textureId: activeTextureId,
      highlight: highlightTextureId && highlightColor ? { textureId: highlightTextureId, color: highlightColor } : null,
      correctArea: correctTextureId && correctColor ? { textureId: correctTextureId, color: correctColor } : null,
      ...(highlightOn === 'shown' ? { highlightOn } : {}),
    });
    // #720: queued behind the model, its textures and the area.
    const kept = viewRef.current;
    if (controller && restoredRef.current !== controller && kept?.modelId === activeModelId) {
      restoredRef.current = controller;
      void controller.restoreView(kept.view);
    }
  }, [
    controller,
    models,
    activeModelId,
    activeTextureId,
    highlightTextureId,
    highlightColor,
    correctTextureId,
    correctColor,
    highlightOn,
  ]);

  // #268 "Zaměřit oblast": through the one adapter, so the camera part of #268 can swap the path behind it.
  // A result without an answer has the correct area only; it is here only when the answers may be shown.
  const focusable = highlight ?? correctArea ?? null;
  const canFocusArea = !!controller && !!activeModelId && !!focusable && !contextLost;
  const focusArea = () => focusSelectedArea(controller, activeModelId, focusable);

  // #268 (DEVCR m1): the keys work wherever focus is in the stage – the canvas and every panel button that names its
  // key – except in fields with keys of their own. A key the scene already handled on the canvas (camera operations,
  // `bindKeyboardControls`) arrives prevented and is not run twice; O and F are only handled here.
  const onStageKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isEditable(event.target)) return;
    const command = shortcutFor(event);
    if (!command) return;
    if (command === 'focusArea') {
      if (focusArea()) event.preventDefault();
      return;
    }
    if (command === 'callouts') {
      // Only where callouts are offered (never in a quiz): elsewhere L is no key of the viewer.
      if (calloutsAvailable) {
        toggleCallouts();
        event.preventDefault();
      }
      return;
    }
    if (command === 'fullscreen') void fullscreen.toggle();
    else if (command.startsWith('view:')) actions?.view(command.slice('view:'.length) as ViewPreset);
    else actions?.[command as CameraCommand]();
    event.preventDefault();
  };

  const changeOpacity = (opacity: number) => {
    setMaskOpacity(opacity);
    controller?.setMaskOpacity(opacity, activeModelId && highlight ? { modelId: activeModelId, ...highlight } : null);
  };

  const changeBackground = (spec: BackgroundSpec | null) => {
    backgroundRef.current = spec;
    void (spec ? controller?.setBackground(spec) : controller?.restoreDefaultBackground());
  };

  const cancel = () => {
    controller?.cancelLoading();
    setProgress(null);
    setStatus('cancelled');
    setCancelledKey(activeKey);
    setCut(textureUrls(activeEntry).filter((url) => !textureSet.has(url)));
  };

  const phaseText = useMemo(() => {
    switch (progress?.phase) {
      case 'preparing':
        return t('progress.preparing');
      case 'downloading-model':
        return t('progress.downloadingModel');
      case 'cached-model':
        return t('progress.cachedModel');
      case 'parsing-model':
      case 'model-loaded':
        return t('progress.parsingModel');
      case 'downloading-texture':
      case 'texture-loaded':
        return t('progress.downloadingTexture');
      default:
        return t('progress.working');
    }
  }, [progress?.phase, t]);
  // Between the scene being ready and the first download of the active model the queue is briefly empty: that is not
  // "idle" – the model the host asked for is not on screen yet. Settled means the active model rendered or failed, so
  // hosts and tests waiting for a settled state never stop at that gap (CI fix after M2-6: the LoadError story read
  // "loading" after catching it).
  // A later download does not end "cancelled" for good while the texture it left out is still missing.
  const stillCut =
    status === 'idle' &&
    textureUrls(activeEntry).some((url) => cut.includes(url) && !textureSet.has(url) && !lostTextures.has(url));
  const cancelled = status === 'cancelled' || stillCut;
  const awaitingModel =
    status === 'idle' && !!activeModelId && !unavailable && !failed && !stillCut && renderedModelId !== activeModelId;
  const shownStatus = stillCut ? 'cancelled' : awaitingModel ? 'loading' : status;
  const loading = shownStatus === 'loading' || shownStatus === 'starting';
  // Another model is chosen: the one drawn has left the stage.
  if (renderedModelId && renderedModelId !== activeModelId) {
    setRenderedModelId(null);
    setDrawn(undefined);
  }
  // A model taken out of `models` leaves the scene.
  if (drawn && !models.some((m) => entryKey(m) === drawn)) setDrawn(undefined);
  // #614: the active model is not on screen and will not be: the stage's tools for it are off.
  const noModel = (unavailable || failed || cancelled) && (!activeEntry || entryKey(activeEntry) !== drawn);
  // What is said about the model on screen is said once it is there.
  // #720: a lost context matters only where there is something to draw again; its notice stands for the others.
  const lost = contextLost && !noModel;
  const toolsOff = noModel || lost;
  const onScreen = !!activeModelId && renderedModelId === activeModelId && !toolsOff && !failed;
  // A chosen area that needs a texture which is not there is not said to be shown without saying so.
  const notHighlighted =
    !!highlight &&
    highlightOn !== 'shown' &&
    [activeEntry?.mainTextureUrl, activeEntry?.textures?.find((t) => t.id === highlight.textureId)?.url].some(
      (url) => !!url && (lostTextures.has(url) || (cancelled && !textureSet.has(url))),
    );
  const rowTexture = selectionTexture(highlight, areas, areaLabels, offeredTexture);
  const selection = selectedText(highlight, rowTexture ? [] : offeredAreas(areas, offeredTexture), areaLabels, t);
  // A click that hit no area is said beside what stays selected (#668), and so is why that one is not drawn.
  const notDrawn = notHighlighted ? t('areas.notHighlighted') : highlightFailed ? t('areas.highlightFailed') : null;
  const rowText = selection && notDrawn ? `${selection} ${notDrawn}` : selection;
  const rowNote = unmatchedPick ? t('areas.picked') : null;
  // What goes while it has the focus (a tool, a notice) passes it to "Zkusit znovu", or to the scene without a retry.
  useEffect(() => {
    noModelRef.current = noModel;
  }, [noModel]);
  useLayoutEffect(() => {
    const focused = focusedRef.current;
    if (!focused) return;
    // Gone with the focus on it (not left for somewhere else before), or shut off.
    const lost = focused.isConnected
      ? toolsOff && focused.closest('[inert],[hidden],:disabled')
      : document.activeElement === document.body;
    if (lost) (noticesRef.current?.querySelector('button') ?? canvasRef.current)?.focus();
  }, [toolsOff, failed, cancelled]);
  // The keyboard help (#268; L only where callouts are offered, #286): the canvas description and the "?" panel (#452).
  const helpText = `${t('scene.hint')}${calloutsAvailable ? ` ${t('scene.hintCallouts')}` : ''}`;

  // The panel "Textura a oblasti" (#668): the texture switch of a host that has one and the areas of the shown texture.
  const { offered, choices, noNamedAreas } = specimen({
    areas,
    listHidden: props.areaList === 'hidden',
    offeredTexture,
    textures,
    switching: !!onTextureChange,
  });
  const chooseFromList = (area: ViewerArea) => {
    selectArea(area);
    // On a phone the panel closes, so the model shows; the row says what was chosen and takes the focus.
    if (panelRef.current?.closeOnPhone()) rowRef.current?.focus();
  };
  /** Where the focus goes when a button of the row goes away: the list of areas, else the scene. */
  const focusAfterRow = useCallback(() => {
    if (!panelRef.current?.focusAreas()) canvasRef.current?.focus();
  }, []);
  // Drawn on the main texture while another one is chosen: the panel says so (#668); not where it is not drawn (#808).
  const selectionReturnsTo =
    selection && !notHighlighted && highlightOn === 'main' && activeTextureId !== null && activeEntry?.mainTextureUrl
      ? textures.find((texture) => texture.id === activeTextureId)?.label
      : undefined;
  const panel =
    choices || offered.length > 0 || noNamedAreas ? (
      <SpecimenPanel
        ref={panelRef}
        wide={stageWide}
        onShown={() => {
          if (appearanceRef.current?.isOpen() && !holdsBoth()) appearanceRef.current.close();
        }}
        narrow={narrow}
        openOnWide={props.areaList !== 'collapsible'}
        {...(choices && onTextureChange
          ? {
              texture: {
                choices,
                activeId: activeTextureId,
                onSelect: onTextureChange,
                selectionReturnsTo: selectionReturnsTo ?? null,
              },
            }
          : {})}
        {...(offered.length > 0
          ? { areas: { areas: offered, selected: highlight ?? null, onSelect: chooseFromList } }
          : {})}
        noNamedAreas={noNamedAreas}
      />
    ) : null;

  // #720 "Zkusit znovu": what was learnt from the old scene is forgotten with it. A browser that lost the context may
  // give none for a while: the lost state and its button stay then.
  const redraw = () => {
    if (!detectWebGL2()) return setRefused((n) => n + 1);
    // Only a camera that framed the model is worth keeping; before that the one kept earlier stays.
    const view = renderedModelId === activeModelId ? controller?.getView() : null;
    if (view && activeModelId) viewRef.current = { modelId: activeModelId, view };
    // A view of another model would come back after a switch back to it (#724).
    else if (viewRef.current?.modelId !== activeModelId) viewRef.current = null;
    focusRetriedRef.current = true;
    setController(null);
    setActions(null);
    setStatus('starting');
    setProgress(null);
    setRenderedModelId(null);
    setDrawn(undefined);
    setFailures(new Map());
    setLostTextures(new Set());
    setTextureSet(new Set());
    setFailedHighlight(null);
    setUnmatchedPick(false);
    setCut([]);
    setPartsFailed(false);
    setPartsMode(readPartsTexturePreference());
    setPartsUnavailable(new Set());
    partsSentRef.current = false;
    setRun((n) => n + 1);
  };

  // The viewer's own notices: above the stage (#614), inside the fullscreen element, where nothing outside it is shown
  // (native) or reachable (the fallback's inert page). Shell toasts stay outside: a known limitation (README).
  const notices = (
    <>
      {lost ? (
        <Notification
          tone="danger"
          title={t('contextLost.title')}
          action={
            <Button variant="secondary" onPress={redraw}>
              {t('error.retry')}
            </Button>
          }
        >
          {refused ? t('contextLost.still', { count: refused }) : t('contextLost.body')}
        </Notification>
      ) : null}
      {cancelled && !lost ? (
        <Notification
          tone="info"
          title={t('cancelled.title')}
          action={
            <Button variant="secondary" onPress={() => onRetry(selected)}>
              {t('cancelled.retry')}
            </Button>
          }
        />
      ) : null}
      {unavailable ? (
        <Notification tone="info" live="off" title={t('unavailable.title')}>
          {t('unavailable.body')}
        </Notification>
      ) : null}
      {failed && !lost ? (
        <Notification
          tone="danger"
          title={textureOnly ? t('error.textureTitle') : t('error.title')}
          action={
            <Button variant="secondary" onPress={() => onRetry(selected)}>
              {t('error.retry')}
            </Button>
          }
        >
          {textureOnly ? t('error.textureBody') : t('error.body')}
        </Notification>
      ) : null}
    </>
  );

  return (
    <div
      className={styles.viewer}
      data-viewer-state={lost ? 'lost' : unavailable ? 'unavailable' : failed ? 'error' : shownStatus}
      data-rendered-model={renderedModelId ?? undefined}
      aria-busy={loading}
    >
      <div
        ref={attachFullscreenRoot}
        className={styles.fullscreenRoot}
        data-fullscreen-root=""
        data-fullscreen={fullscreen.mode ?? undefined}
        onFocus={(event) => {
          focusedRef.current = event.target;
        }}
        // A switch of the tab or the window blurs too, and the element stays the focused one.
        onBlur={(event) => {
          if (document.activeElement !== event.target) focusedRef.current = null;
        }}
      >
        {/* Before the stage: read and reached where it is drawn (#614). One element in and out of fullscreen, so an
          alert is not announced again and a focused Retry stays. */}
        <div ref={noticesRef} className={styles.notices}>
          {notices}
        </div>
        {/* Keyboard shortcuts for the whole stage (onStageKeyDown); the canvas itself is the focusable application. */}
        <div
          className={styles.stage}
          data-tip-bounds=""
          data-fullscreen={fullscreen.mode ?? undefined}
          onKeyDown={onStageKeyDown}
          // The stage clips (overflow: hidden), which still lets the browser scroll it to bring a focused element into
          // view: a view cube face turned away reaches past the edge, and tabbing to it shifted the whole stage (VUI).
          onScroll={(event) => {
            event.currentTarget.scrollTop = 0;
            event.currentTarget.scrollLeft = 0;
          }}
        >
          <div ref={canvasHostRef} className={styles.canvasHost} inert={lost} />
          {calloutsAvailable && calloutsOn && !lost ? (
            <AreaCallouts
              controller={controller}
              modelId={activeModelId}
              ready={!!activeModelId && renderedModelId === activeModelId}
              areas={calloutList}
              selected={highlight ?? null}
              onSelect={(area) => selectArea(area)}
            />
          ) : null}
          {loading && progress ? (
            <div className={styles.progress}>
              <p className={styles.progressText} aria-hidden="true">
                {phaseText}
              </p>
              <progress
                className={styles.progressBar}
                max={100}
                value={progress.percent >= 0 ? progress.percent : undefined}
                aria-label={t('progress.label')}
              />
              <Button variant="secondary" onPress={cancel}>
                {t('progress.cancel')}
              </Button>
            </div>
          ) : null}
          {/* Over the model (VUI), after the canvas in the DOM: the left rail (the panel of textures and areas, then
            "Vzhled"; one column, so they never overlap), the view cube top right, the row of the selection at the
            bottom, the camera panel bottom right. On a phone the row and the rail lie below the model (CSS), and come
            after the cube here too: Tab follows what is seen (#668). Keys move them without making them anew. */}
          {arrange(narrow, {
            rail: (
              <div key="rail" ref={railRef} className={styles.rail} data-scene-overlay="" inert={toolsOff}>
                {panel}
                <AppearancePanel
                  maskOpacity={maskOpacity}
                  onMaskOpacityChange={changeOpacity}
                  onBackgroundChange={changeBackground}
                  ref={appearanceRef}
                  onOpen={() => {
                    if (!holdsBoth()) panelRef.current?.close();
                  }}
                  {...(calloutsAvailable ? { callouts: { pressed: calloutsOn, onToggle: toggleCallouts } } : {})}
                  {...(partsAllowed && !unavailable && !failed
                    ? { partsTexture: { mode: shownPartsMode, onChange: changePartsMode, note: partsNote } }
                    : {})}
                />
              </div>
            ),
            cube: <ViewCube key="cube" ref={cubeRef} actions={actions} orientation={orientation} inert={toolsOff} />,
            row: (
              <SelectionRow
                key="row"
                ref={rowRef}
                text={rowText}
                color={highlight?.color}
                textureName={rowTexture}
                note={rowNote}
                onFocusArea={canFocusArea && highlight && !toolsOff ? () => void focusArea() : undefined}
                onClear={
                  props.areaList !== 'hidden' && !toolsOff
                    ? () => {
                        focusAfterRow();
                        selectArea(null);
                      }
                    : undefined
                }
                onFocusLost={focusAfterRow}
              />
            ),
          })}
          <ViewerControls
            actions={actions}
            onFocusArea={focusArea}
            canFocusArea={canFocusArea}
            isDisabled={toolsOff}
            fullscreen={{ active: fullscreen.active, onToggle: () => void fullscreen.toggle() }}
            {...(toolsOff ? {} : { help: { content: helpText, describedBy: hintId, container: fullscreenRoot } })}
          />
          {/* The viewer's live regions live in the stage, so they keep speaking in fullscreen, where the rest of the
            page is hidden (native) or inert (the fallback) (#268, DEVCR R2 m2). Each is mounted before its text
            changes, so screen readers announce the loading phases (DEVCR-V3 N2) and the availability (DEVCR-M2-6 N3);
            the "not available" notice itself is silent. */}
          <p className={styles.visuallyHidden} role="status" data-testid="progress-status">
            {loading && progress ? phaseText : ''}
          </p>
          <p className={styles.visuallyHidden} role="status" data-testid="availability-status">
            {unavailable ? t('unavailable.title') : ''}
          </p>
        </div>
        {/* #452: the control help is no paragraph under the scene any more but the panel of the "?" button in the camera
          panel's bar. The text stays here, visually hidden, as the canvas's description (and the button's). */}
        <p id={hintId} className={styles.visuallyHidden}>
          {helpText}
        </p>
      </div>

      <SelectionLegend shown={highlightOn === 'shown' && onScreen} selected={!!highlight} />
      <CorrectAreaNote
        areas={areas}
        correctArea={correctArea}
        areaLabels={areaLabels}
        onModel={onScreen}
        failed={highlightFailed}
      />
    </div>
  );
}
