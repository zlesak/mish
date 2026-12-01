import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import type { CameraActions } from '../scene/CameraActions';
import { DownloadError } from '../scene/download';
import { ViewerController, type ViewerModel } from '../scene/ViewerController';
import type { AreaPick, BackgroundSpec, LoadPhase } from '../scene/types';
import { AreaList } from './AreaList';
import { areaText, findArea, visibleAreas, type AreaLabels, type ViewerArea } from './areas';
import { ViewerControls } from './ViewerControls';
import { ViewerErrorBoundary } from './ViewerErrorBoundary';
import { isWebGL2Available } from './webgl';
import styles from './ModelViewer.module.css';

export interface ModelViewerProps {
  /** Models of the page (e.g. of a chapter); downloaded only when shown. */
  models: readonly ViewerModel[];
  /** The model on screen; `null` = none. */
  activeModelId: string | null;
  /** Other texture shown instead of the main texture; `null`/absent = main texture. */
  activeTextureId?: string | null;
  /** Areas the user can select (on the model and in the list). */
  areas?: readonly ViewerArea[];
  /**
   * Highlighted area. Leave `undefined` to let the viewer keep the selection itself (uncontrolled); pass a value or
   * `null` to control it.
   */
  highlightedArea?: ViewerArea | null;
  /** The user selected an area: in the list, or by clicking its colour on the model (`pick` then set). */
  onAreaSelect?: (area: ViewerArea | null, pick?: AreaPick) => void;
  /** Access token for downloads (R16: sent as `Authorization: Bearer`, never in the URL). */
  getToken?: () => Promise<string | null> | string | null;
  /** Name of the model, part of the scene's accessible name. */
  modelName?: string;
  /** Picture shown when the scene cannot run (no WebGL 2), with its text alternative. */
  poster?: { src: string; alt: string };
  onModelRendered?: (modelId: string) => void;
  onError?: (error: unknown) => void;
  /** WebGL 2 probe; replaceable in tests and stories. */
  detectWebGL2?: () => boolean;
  /**
   * The active model is not available (#50): a file of it – the model file or one of its textures – answered 404/410
   * (a draft for a student, deleted, files replaced by a newer version: the host's detail is stale), or the model is
   * missing from `models`. The viewer shows "Model teď není dostupný" instead of an error. A file of another model in
   * `models` failing does not affect the model on screen; that model shows the state once it is active.
   */
  onUnavailable?: (modelId: string) => void;
  /**
   * The area list under the scene: always shown (default), or `collapsible` – folded behind "Oblasti modelu (N)" on a
   * narrow screen (below 40rem), e.g. under a chapter's text on a phone (M2-8). Wide screens always show it. `hidden`:
   * no list at all, for a host with its own control of the same selection (the quiz player's letter radios, M3-9) –
   * the selection, its announcement and the correct-area note stay.
   */
  areaList?: 'shown' | 'collapsible' | 'hidden';
  /**
   * How areas are named (#41): `names` (default, `label` of each area) or `letters` – quiz questions on a texture. In
   * letters mode the viewer shows and announces only `area.letter` (the list is a group of toggle buttons named
   * "Oblast C", the title "Vybraná oblast: C"); `label` is never rendered, so a host cannot leak a name by mistake.
   * Areas without a letter are not shown.
   */
  areaLabels?: AreaLabels;
  /**
   * The correct area of a result (#40): outlined (dashed black and white line plus hatching, so it is visible without
   * colour) on the model and named under the scene. Pass it only when the result may show the answer (R47); the
   * viewer holds nothing else of the key.
   */
  correctArea?: { textureId: string; color: string } | null;
  /** Imperative API for the host, e.g. links in the chapter text (#48). */
  ref?: Ref<ModelViewerHandle>;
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
}

type Failure = { kind: 'unavailable' | 'error'; entry: string };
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

type Status = 'starting' | 'idle' | 'loading' | 'cancelled' | 'error';
type Progress = { percent: number; phase: LoadPhase };

const sameArea = (a: ViewerArea | null | undefined, b: ViewerArea | null | undefined) =>
  a?.textureId === b?.textureId && a?.color === b?.color;

/**
 * The 3D scene as a React component (#20): props in, events out, instead of the old Vaadin server calls. Keyboard
 * controls on the canvas (`role="application"`, named, described by the key hint), a control panel, the area list as
 * the keyboard alternative of clicking, load progress with cancel, an error state and a fallback without WebGL 2.
 */
export function ModelViewer(props: ModelViewerProps) {
  const { detectWebGL2 = isWebGL2Available } = props;
  const [webgl2] = useState(() => detectWebGL2());
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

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
      <ViewerScene key={attempt} {...props} onRetry={retry} focusOnStart={attempt > 0} />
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

/** No WebGL 2: a clear message, the poster and the area list – never an empty canvas (docs/nfr.md). */
function ViewerFallback({
  areas = [],
  highlightedArea,
  onAreaSelect,
  poster,
  activeModelId,
  areaList,
  areaLabels = 'names',
  correctArea,
  ref,
}: ModelViewerProps) {
  const { t } = useTranslation('viewer');
  const [selected, setSelected] = useState<ViewerArea | null>(null);
  const current = highlightedArea !== undefined ? highlightedArea : selected;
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
    }),
    [activeModelId, areas, areaLabels, onAreaSelect],
  );
  return (
    <div className={styles.viewer} data-viewer-state="fallback">
      <Notification tone="warning" live="polite" title={t('fallback.title')}>
        {t('fallback.body')}
      </Notification>
      {poster ? <img className={styles.poster} src={poster.src} alt={poster.alt} /> : null}
      {areaList === 'hidden' ? null : (
        <AreaList
          areas={areas}
          collapsible={areaList === 'collapsible'}
          areaLabels={areaLabels}
          selected={current}
          onSelect={(area) => {
            setSelected(area);
            onAreaSelect?.(area);
          }}
        />
      )}
      <p className={styles.announcement} role="status">
        {selectedText(current, areaLabels, t)}
      </p>
      <CorrectAreaNote areas={areas} correctArea={correctArea} areaLabels={areaLabels} />
    </div>
  );
}

type Translate = ReturnType<typeof useTranslation>['t'];

/** "Vybraná oblast: …" in the mode's words; letters mode never reads `label`. */
function selectedText(area: ViewerArea | null | undefined, mode: AreaLabels, t: Translate): string | null {
  if (!area) return null;
  if (mode === 'letters') return area.letter ? t('areas.selectedLetter', { letter: area.letter }) : null;
  return area.label ? t('areas.selected', { name: area.label }) : null;
}

/** The correct area in words, so a result does not rest on the outline alone (#40). */
function CorrectAreaNote({
  areas,
  correctArea,
  areaLabels,
}: {
  areas: readonly ViewerArea[];
  correctArea: ModelViewerProps['correctArea'];
  areaLabels: AreaLabels;
}) {
  const { t } = useTranslation('viewer');
  const area = correctArea ? findArea(visibleAreas(areas, areaLabels), correctArea.textureId, correctArea.color) : null;
  const text = area ? areaText(area, areaLabels) : '';
  return text ? (
    <p className={styles.correctNote} data-testid="correct-area">
      {t('areas.correct', { name: text })}
    </p>
  ) : null;
}

function ViewerScene(props: ModelViewerProps & { onRetry: () => void; focusOnStart: boolean }) {
  const {
    models,
    activeModelId,
    activeTextureId = null,
    areas = [],
    highlightedArea,
    modelName,
    areaLabels = 'names',
    correctArea,
    onRetry,
    ref,
  } = props;
  const { t } = useTranslation('viewer');
  const hintId = useId();
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const notificationRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef(props);
  const [controller, setController] = useState<ViewerController | null>(null);
  const [actions, setActions] = useState<CameraActions | null>(null);
  const [status, setStatus] = useState<Status>('starting');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [renderedModelId, setRenderedModelId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ViewerArea | null>(null);
  const [unmatchedPick, setUnmatchedPick] = useState(false);
  const [maskOpacity, setMaskOpacity] = useState(0.5);
  /** A highlight requested from outside for a model that is not active yet (#48). */
  const pendingHighlightRef = useRef<{ modelId: string; textureId: string; color: string } | null>(null);
  const activeMissing = !!activeModelId && !models.some((m) => m.id === activeModelId);
  /** Active model + models when a file answered 404; "not available" holds only while they are the same. */
  /**
   * Failed loads per model (DEVCR-M2-6 F1): every model in `models` is loaded, so a failure belongs to its own model and
   * shows only while that model is active, and only for the version (URL + `version`) that failed.
   */
  const [failures, setFailures] = useState<ReadonlyMap<string, Failure>>(() => new Map());

  useEffect(() => {
    latestRef.current = props;
  });

  const highlight = highlightedArea !== undefined ? highlightedArea : selected;

  const selectArea = useCallback((area: ViewerArea | null, pick?: AreaPick) => {
    pendingHighlightRef.current = null;
    setSelected(area);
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
    canvas.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight Plus Minus R');
    canvas.tabIndex = 0;
    host.append(canvas);
    canvasRef.current = canvas;
    if (latestRef.current.focusOnStart) canvas.focus();
    const instance = new ViewerController({
      getToken: () => latestRef.current.getToken?.() ?? null,
      onProgress: (percent, phase) => {
        if (phase === 'done' || phase === 'error') setProgress(null);
        else setProgress({ percent, phase });
      },
      onBusyChange: (description) => {
        if (description === 'show-model' || description?.startsWith('add-')) {
          setStatus((s) => (s === 'error' ? s : 'loading'));
        }
        if (description === null) {
          setStatus((s) => (s === 'loading' || s === 'starting' ? 'idle' : s));
          setProgress(null);
        }
      },
      onAreaPicked: (pick) => {
        const { areas: hostAreas = [], areaLabels: mode = 'names' } = latestRef.current;
        const area = findArea(visibleAreas(hostAreas, mode), pick.textureId, pick.color) ?? null;
        selectArea(area, pick);
      },
      onModelRendered: (modelId) => {
        setRenderedModelId(modelId);
        latestRef.current.onModelRendered?.(modelId);
      },
      onError: (error, { modelId }) => {
        setProgress(null);
        const unavailable = isModelUnavailable(error);
        if (!unavailable) latestRef.current.onError?.(error);
        if (!modelId) {
          setStatus('error');
          return;
        }
        const entry = entryKey(latestRef.current.models.find((m) => m.id === modelId));
        setFailures((previous) => {
          const known = previous.get(modelId);
          // "Not available" wins over a later error of the same version (e.g. its other files).
          const kind =
            unavailable || (known?.entry === entry && known.kind === 'unavailable') ? 'unavailable' : 'error';
          return new Map(previous).set(modelId, { kind, entry });
        });
      },
    });
    instance.init(canvas).then(
      () => {
        setActions(instance.getCameraActions());
        setController(instance);
      },
      (error: unknown) => {
        setStatus('error');
        latestRef.current.onError?.(error);
      },
    );
    return () => {
      instance.dispose();
      canvas.remove();
      if (canvasRef.current === canvas) canvasRef.current = null;
    };
  }, [selectArea, hintId]);

  // Another model (or a new list of models) on screen: a previous "not available" no longer applies.

  const activeEntry = models.find((m) => m.id === activeModelId);
  const failure = activeModelId ? failures.get(activeModelId) : undefined;
  const activeFailure = failure && activeEntry && failure.entry === entryKey(activeEntry) ? failure.kind : null;
  const unavailable = activeMissing || activeFailure === 'unavailable';
  const failed = !unavailable && (status === 'error' || activeFailure === 'error');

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
    }),
    [activeModelId, areas, areaLabels, selectArea],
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
    if (status === 'cancelled') notificationRef.current?.querySelector<HTMLElement>('button')?.focus();
  }, [status]);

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
    });
  }, [
    controller,
    models,
    activeModelId,
    activeTextureId,
    highlightTextureId,
    highlightColor,
    correctTextureId,
    correctColor,
  ]);

  const changeOpacity = (opacity: number) => {
    setMaskOpacity(opacity);
    controller?.setMaskOpacity(opacity, activeModelId && highlight ? { modelId: activeModelId, ...highlight } : null);
  };

  const changeBackground = (spec: BackgroundSpec | null) => {
    void (spec ? controller?.setBackground(spec) : controller?.restoreDefaultBackground());
  };

  const cancel = () => {
    controller?.cancelLoading();
    setProgress(null);
    setStatus('cancelled');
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
  const awaitingModel =
    status === 'idle' && !!activeModelId && !unavailable && !failed && renderedModelId !== activeModelId;
  const shownStatus = awaitingModel ? 'loading' : status;
  const loading = shownStatus === 'loading' || shownStatus === 'starting';

  return (
    <div
      className={styles.viewer}
      data-viewer-state={unavailable ? 'unavailable' : failed ? 'error' : shownStatus}
      data-rendered-model={renderedModelId ?? undefined}
      aria-busy={loading}
    >
      <div className={styles.stage} data-tip-bounds="">
        <div ref={canvasHostRef} className={styles.canvasHost} />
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
        <ViewerControls
          actions={actions}
          maskOpacity={maskOpacity}
          onMaskOpacityChange={changeOpacity}
          onBackgroundChange={changeBackground}
        />
      </div>
      {/* Mounted before its text changes, so screen readers announce the loading phases (DEVCR-V3 N2). */}
      <p className={styles.visuallyHidden} role="status" data-testid="progress-status">
        {loading && progress ? phaseText : ''}
      </p>
      <p id={hintId} className={styles.hint}>
        {t('scene.hint')}
      </p>

      {status === 'cancelled' ? (
        <div ref={notificationRef}>
          <Notification
            tone="info"
            title={t('cancelled.title')}
            action={
              <Button variant="secondary" onPress={onRetry}>
                {t('cancelled.retry')}
              </Button>
            }
          />
        </div>
      ) : null}
      {/* Mounted before its text changes, so screen readers announce it (DEVCR-M2-6 N3); the message below is silent. */}
      <p className={styles.visuallyHidden} role="status" data-testid="availability-status">
        {unavailable ? t('unavailable.title') : ''}
      </p>
      {unavailable ? (
        <Notification tone="info" live="off" title={t('unavailable.title')}>
          {t('unavailable.body')}
        </Notification>
      ) : null}
      {failed ? (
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
      ) : null}

      {props.areaList === 'hidden' ? null : (
        <AreaList
          areas={areas}
          collapsible={props.areaList === 'collapsible'}
          areaLabels={areaLabels}
          selected={highlight ?? null}
          onSelect={(area) => selectArea(sameArea(area, highlight) ? null : area)}
        />
      )}
      <p className={styles.announcement} role="status">
        {selectedText(highlight, areaLabels, t) ?? (unmatchedPick ? t('areas.picked') : null)}
      </p>
      <CorrectAreaNote areas={areas} correctArea={correctArea} areaLabels={areaLabels} />
    </div>
  );
}
