import { useEffect, useRef, useState, type RefObject } from 'react';
import type { CameraActions } from '../scene/CameraActions';
import { DownloadError } from '../scene/download';
import type { ViewPose } from '../scene/ThreeJSScene';
import type { BackgroundSpec, LoadPhase } from '../scene/types';
import { ViewerController, type ViewerModel } from '../scene/ViewerController';
import { findArea, offeredAreas, offeringTexture, visibleAreas, type ViewerArea } from './areas';
import { reportLoadFailure, watchContextLoss } from './reportFailure';
import { canvasShortcuts } from './stageShortcuts';
import type { useSceneSelection } from './useAreaSelection';
import type { usePartsTexture } from './usePartsTexture';
import type { ViewCubeHandle } from './ViewCube';
import type { ViewerSettings } from './viewerProps';
import styles from './ModelViewer.module.css';

type Failure = { kind: 'unavailable' | 'error'; entry: string };
const textureUrls = (model: ViewerModel | undefined) =>
  [model?.mainTextureUrl, ...(model?.textures ?? []).map((texture) => texture.url)].filter((url) => !!url) as string[];
const entryKey = (model: ViewerModel | undefined) => (model ? `${model.url} ${model.version ?? ''}` : '');

/** A 404/410 of a model file: the model is not available (any more), not a failure of the viewer. */
export const isModelUnavailable = (error: unknown): boolean =>
  error instanceof DownloadError && (error.status === 404 || error.status === 410);

/** No callback of a disposed scene reaches the component, which a retry keeps (#720). */
function whileLive<T extends object>(live: () => boolean, callbacks: T): T {
  return Object.fromEntries(
    Object.entries(callbacks).map(([name, call]) => [
      name,
      (...args: unknown[]) => (live() ? (call as (...a: unknown[]) => unknown)(...args) : undefined),
    ]),
  ) as T;
}

/** How long a lost WebGL context may take to come back by itself before the viewer says so (#720). */
const CONTEXT_WAIT_MS = 1_000;

type Status = 'starting' | 'idle' | 'loading' | 'cancelled' | 'error';
type Progress = { percent: number; phase: LoadPhase };

/** The elements of the scene, and what its callbacks reach: they outlive the render they were made in. */
export interface ViewerStage {
  latestRef: RefObject<ViewerSettings & { focusOnStart?: boolean }>;
  /** The element the canvas is put into. */
  canvasHostRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  cubeRef: RefObject<ViewCubeHandle | null>;
  /** Id of the key hint that describes the canvas. */
  hintId: string;
  /** Accessible name of the canvas, written by `useCanvasLabel`. */
  labelRef: RefObject<string>;
}

/**
 * The scene behind the viewer: one `ViewerController` with its canvas, what it reports (loading, failures, a lost
 * context), cancelling and retrying, and the state of the stage that follows from it.
 */
export function useViewerController(
  {
    models,
    activeModelId,
    detectWebGL2,
  }: Pick<ViewerSettings, 'models' | 'activeModelId'> & { detectWebGL2: () => boolean },
  { latestRef, canvasHostRef, canvasRef, cubeRef, hintId, labelRef }: ViewerStage,
  {
    selectArea,
    setUnmatchedPick,
    setFailedHighlight,
    retryRef,
  }: Pick<ReturnType<typeof useSceneSelection>, 'selectArea' | 'setUnmatchedPick' | 'setFailedHighlight' | 'retryRef'>,
  { onAsIs, onUnavailable }: Pick<ReturnType<typeof usePartsTexture>, 'onAsIs' | 'onUnavailable'>,
) {
  const noModelRef = useRef(false);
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
  const [maskOpacity, setMaskOpacity] = useState(0.5);
  /** The chosen background, for the scene of a retry. */
  const backgroundRef = useRef<BackgroundSpec | null>(null);
  const opacityRef = useRef(maskOpacity);
  useEffect(() => {
    opacityRef.current = maskOpacity;
  });
  const activeMissing = !!activeModelId && !models.some((m) => m.id === activeModelId);
  /**
   * Failed loads per model: every model in `models` is loaded, so a failure belongs to its own model and
   * shows only while that model is active, and only for the version (URL + `version`) that failed.
   */
  const [failures, setFailures] = useState<ReadonlyMap<string, Failure>>(() => new Map());
  /** Addresses of the textures that failed and have not loaded since. */
  const [lostTextures, setLostTextures] = useState<ReadonlySet<string>>(() => new Set());

  /** Addresses of the textures in the scene. */
  const [textureSet, setTextureSet] = useState<ReadonlySet<string>>(() => new Set());
  /** The textures a cancel left out. */
  const [cut, setCut] = useState<readonly string[]>([]);
  /** The model and version the cancel was said of. */
  const [cancelledKey, setCancelledKey] = useState<string>();

  // One controller, WebGL context and <canvas> per run of this effect; cleanup – leaving the page – cancels downloads
  // (R16 / #20) and forces the context loss. The canvas is created here, not rendered by React: when React runs the
  // effect again on the same DOM (<Activity> shown again, StrictMode), a canvas whose context was lost cannot get a
  // new one.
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
      onPartsAsIs: onAsIs,
      onPartsUnavailable: onUnavailable,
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
    // All but `run` are stable: only a retry makes another scene.
  }, [
    selectArea,
    hintId,
    run,
    canvasHostRef,
    canvasRef,
    cubeRef,
    latestRef,
    retryRef,
    setFailedHighlight,
    setUnmatchedPick,
    onAsIs,
    onUnavailable,
    labelRef,
  ]);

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
  }, [unavailable, activeModelId, latestRef]);

  // Between the scene being ready and the first download of the active model the queue is briefly empty: that is not
  // "idle" – the model the host asked for is not on screen yet. Settled means the active model rendered or failed, so
  // hosts and tests waiting for a settled state never stop at that gap.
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
  const cancel = () => {
    controller?.cancelLoading();
    setProgress(null);
    setStatus('cancelled');
    setCancelledKey(activeKey);
    setCut(textureUrls(activeEntry).filter((url) => !textureSet.has(url)));
  };

  // #720 "Zkusit znovu" after a lost context: what was learnt from the old scene is forgotten with it. A browser that
  // lost the context may give none for a while: the lost state and its button stay then, and `false` comes back.
  const redraw = () => {
    if (!detectWebGL2()) {
      setRefused((n) => n + 1);
      return false;
    }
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
    setCut([]);
    setRun((n) => n + 1);
    return true;
  };

  const changeOpacity = (opacity: number, highlight: ViewerArea | null) => {
    setMaskOpacity(opacity);
    controller?.setMaskOpacity(opacity, activeModelId && highlight ? { modelId: activeModelId, ...highlight } : null);
  };

  const changeBackground = (spec: BackgroundSpec | null) => {
    backgroundRef.current = spec;
    void (spec ? controller?.setBackground(spec) : controller?.restoreDefaultBackground());
  };

  return {
    controller,
    actions,
    progress,
    renderedModelId,
    activeEntry,
    unavailable,
    failed,
    textureOnly,
    cancelled,
    /** The load was cancelled just now (`cancelled` also holds while a texture it left out is missing). */
    statusCancelled: status === 'cancelled',
    lost,
    refused,
    loading,
    toolsOff,
    onScreen,
    contextLost,
    state: lost ? 'lost' : unavailable ? 'unavailable' : failed ? 'error' : shownStatus,
    /** Whether a texture is not there: it failed, or a cancel left it out. */
    isMissing: (url: string) => lostTextures.has(url) || (cancelled && !textureSet.has(url)),
    cancel,
    redraw,
    maskOpacity,
    changeOpacity,
    changeBackground,
    viewRef,
    restoredRef,
    /** Read by the scene's callbacks; written by `useSceneSync`, in its place among the effects. */
    noModel,
    noModelRef,
  };
}

/** The accessible name of the canvas. */
export function useCanvasLabel(
  label: string,
  labelRef: RefObject<string>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
) {
  useEffect(() => {
    labelRef.current = label;
    canvasRef.current?.setAttribute('aria-label', label);
  }, [label, labelRef, canvasRef]);
}

/** Tells the controller what to show: the models, the active one, its texture and the areas drawn on it. */
export function useSceneSync(
  {
    controller,
    viewRef,
    restoredRef,
    noModel,
    noModelRef,
  }: Pick<ReturnType<typeof useViewerController>, 'controller' | 'viewRef' | 'restoredRef' | 'noModel' | 'noModelRef'>,
  {
    models,
    activeModelId,
    activeTextureId,
    highlight,
    correctArea,
    highlightOn,
  }: {
    models: readonly ViewerModel[];
    activeModelId: string | null;
    activeTextureId: string | null;
    highlight: ViewerArea | null;
    correctArea: ViewerSettings['correctArea'];
    highlightOn: NonNullable<ViewerSettings['highlightOn']>;
  },
) {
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
    viewRef,
    restoredRef,
  ]);
  useEffect(() => {
    noModelRef.current = noModel;
  }, [noModel, noModelRef]);
}
