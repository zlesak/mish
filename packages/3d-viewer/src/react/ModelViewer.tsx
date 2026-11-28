import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import type { CameraActions } from '../scene/CameraActions';
import { ViewerController, type ViewerModel } from '../scene/ViewerController';
import type { AreaPick, BackgroundSpec, LoadPhase } from '../scene/types';
import { AreaList } from './AreaList';
import { findArea, type ViewerArea } from './areas';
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
function ViewerFallback({ areas = [], highlightedArea, onAreaSelect, poster }: ModelViewerProps) {
  const { t } = useTranslation('viewer');
  const [selected, setSelected] = useState<ViewerArea | null>(null);
  const current = highlightedArea !== undefined ? highlightedArea : selected;
  return (
    <div className={styles.viewer} data-viewer-state="fallback">
      <Notification tone="warning" live="polite" title={t('fallback.title')}>
        {t('fallback.body')}
      </Notification>
      {poster ? <img className={styles.poster} src={poster.src} alt={poster.alt} /> : null}
      <AreaList
        areas={areas}
        selected={current}
        onSelect={(area) => {
          setSelected(area);
          onAreaSelect?.(area);
        }}
      />
      <p className={styles.announcement} role="status">
        {current ? t('areas.selected', { name: current.label }) : null}
      </p>
    </div>
  );
}

function ViewerScene(props: ModelViewerProps & { onRetry: () => void; focusOnStart: boolean }) {
  const { models, activeModelId, activeTextureId = null, areas = [], highlightedArea, modelName, onRetry } = props;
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

  useEffect(() => {
    latestRef.current = props;
  });

  const highlight = highlightedArea !== undefined ? highlightedArea : selected;

  const selectArea = useCallback((area: ViewerArea | null, pick?: AreaPick) => {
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
        const area = findArea(latestRef.current.areas ?? [], pick.textureId, pick.color) ?? null;
        selectArea(area, pick);
      },
      onModelRendered: (modelId) => {
        setRenderedModelId(modelId);
        latestRef.current.onModelRendered?.(modelId);
      },
      onError: (error) => {
        setStatus('error');
        setProgress(null);
        latestRef.current.onError?.(error);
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
  useEffect(() => {
    controller?.sync(models, {
      activeModelId,
      textureId: activeTextureId,
      highlight: highlightTextureId && highlightColor ? { textureId: highlightTextureId, color: highlightColor } : null,
    });
  }, [controller, models, activeModelId, activeTextureId, highlightTextureId, highlightColor]);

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
  const loading = status === 'loading' || status === 'starting';

  return (
    <div
      className={styles.viewer}
      data-viewer-state={status}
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
      {status === 'error' ? (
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

      <AreaList
        areas={areas}
        selected={highlight ?? null}
        onSelect={(area) => selectArea(sameArea(area, highlight) ? null : area)}
      />
      <p className={styles.announcement} role="status">
        {highlight ? t('areas.selected', { name: highlight.label }) : unmatchedPick ? t('areas.picked') : null}
      </p>
    </div>
  );
}
