import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { AppearancePanel } from './AppearancePanel';
import { AreaCallouts } from './AreaCallouts';
import { ControlHelp } from './ControlHelp';
import { areaText, findArea, offeredAreas, type ViewerArea } from './areas';
import { ViewCube, type ViewCubeHandle } from './ViewCube';
import { focusSelectedArea } from './focusArea';
import { useFullscreen } from './fullscreen';
import { partsTextureAllowed } from './partsTexture';
import { reportViewerFailure } from './reportFailure';
import { SelectionRow } from './SelectionRow';
import { CorrectAreaNote, SelectionLegend, selectedText } from './SelectionNotes';
import { specimen, selectionTexture } from './specimen';
import { SpecimenPanel } from './SpecimenPanel';
import { onStageKey } from './stageShortcuts';
import { useSceneSelection, useSelectionDrops } from './useAreaSelection';
import { useCallouts } from './useCallouts';
import { useCancelledFocus, useFocusKeeping } from './useFocusKeeping';
import { usePartsTexture, usePartsTextureSync } from './usePartsTexture';
import { useStageLayout } from './useStageLayout';
import { useCanvasLabel, useSceneSync, useViewerController } from './useViewerController';
import { useViewerHandle } from './useViewerHandle';
import { ViewerControls } from './ViewerControls';
import { ViewerErrorBoundary } from './ViewerErrorBoundary';
import { ViewerFallback } from './ViewerFallback';
import { ViewerFailed, ViewerNotices } from './ViewerNotices';
import { settingsOf, type ModelViewerProps, type ViewerSettings } from './viewerProps';
import { isWebGL2Available } from './webgl';
import { NO_KEYBOARD, useMediaQuery } from './useMediaQuery';
import styles from './ModelViewer.module.css';

export { isModelUnavailable } from './useViewerController';
export type { ExploreViewerProps, ModelViewerHandle, ModelViewerProps, QuizViewerProps } from './viewerProps';

/**
 * The 3D scene as a React component (#20): props in, events out. Keyboard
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

/** The overlays of the stage in the order they are read and reached: what lies below the model on a phone last. */
function arrange(narrow: boolean, parts: { rail: ReactNode; cube: ReactNode; row: ReactNode }): ReactNode[] {
  return narrow ? [parts.cube, parts.row, parts.rail] : [parts.rail, parts.cube, parts.row];
}

/** The host's content in full screen (#613). What goes with the keyboard in it says so: it is not dropped. */
function FullscreenContent({ onFocusLost, children }: { onFocusLost: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const lostRef = useRef(onFocusLost);
  useEffect(() => {
    lostRef.current = onFocusLost;
  });
  useLayoutEffect(() => {
    const element = ref.current;
    return () => {
      // Read before the element leaves the page; the focus is given once it has.
      if (element?.contains(document.activeElement)) queueMicrotask(() => lostRef.current());
    };
  }, []);
  return (
    <div ref={ref} className={styles.fullscreenContent} data-fullscreen-content="">
      {children}
    </div>
  );
}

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
    modelName,
    areaLabels = 'names',
    correctArea,
    highlightOn = 'main',
    orientation,
    areaCallouts,
    textures = [],
    onTextureChange,
    onRetry,
    detectWebGL2,
    ref,
  } = props;
  const { t } = useTranslation('viewer');
  const noKeyboard = useMediaQuery(NO_KEYBOARD);
  const hintId = useId();
  // On a phone what the bar's buttons open stands after all of them: one place for each, in their order.
  const [belowPanel, setBelowPanel] = useState<HTMLElement | null>(null);
  const [belowAppearance, setBelowAppearance] = useState<HTMLElement | null>(null);
  const [belowControls, setBelowControls] = useState<HTMLElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // The order of the hooks is the order of their effects, and so of the calls on the controller and to the host.
  const { railRef, panelRef, appearanceRef, narrow, stageWide, aside, choose } = useStageLayout();
  const latestRef = useRef(props);
  useEffect(() => {
    latestRef.current = props;
  });
  // Fullscreen takes the stage with the hint and the viewer's notices (one element each, never remounted on a toggle).
  const fullscreenRef = useRef<HTMLDivElement>(null);
  // An Escape from anywhere closes the panel "Textura a oblasti" before it leaves the full screen (#668).
  const fullscreen = useFullscreen(
    fullscreenRef,
    // Not while the tools are shut off (a failed or missing model): there is no panel to close.
    () => {
      if (railRef.current?.hasAttribute('inert') || !panelRef.current?.close()) return false;
      choose('panel', false);
      return true;
    },
  );
  // #613: the host hears of full screen for as long as it lasts, also when the viewer goes away in it.
  useEffect(() => {
    if (!fullscreen.active) return undefined;
    latestRef.current.onFullscreenChange?.(true);
    // The latest callback on purpose: the host's of now, not of when full screen began.
    return () => latestRef.current.onFullscreenChange?.(false);
  }, [fullscreen.active]);
  // The same element as state: in full screen the control help's panel is rendered into it (#452), so it shows in native
  // fullscreen. Otherwise it is rendered into the page, where its height is capped to the window.
  const [fullscreenRoot, setFullscreenRoot] = useState<HTMLDivElement | null>(null);
  const attachFullscreenRoot = useCallback((element: HTMLDivElement | null) => {
    fullscreenRef.current = element;
    setFullscreenRoot(element);
  }, []);
  /** The view cube follows the camera: the scene's turns go straight to the cube, which writes its transform. */
  const cubeRef = useRef<ViewCubeHandle>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const noticesRef = useRef<HTMLDivElement>(null);

  const textureSwitch = props.activeTextureId;
  const selection = useSceneSelection(props, latestRef);
  const { highlight, selectArea } = selection;
  const parts = usePartsTexture();
  const label = modelName ? t('scene.labelWithName', { name: modelName }) : t('scene.label');
  const labelRef = useRef(label);
  const scene = useViewerController(
    { models, activeModelId, detectWebGL2 },
    { latestRef, canvasHostRef, canvasRef, cubeRef, hintId, labelRef },
    selection,
    parts,
  );
  const { controller, actions, activeEntry, unavailable, failed, lost, toolsOff, loading, progress } = scene;
  useViewerHandle(ref, { activeModelId, areas, areaLabels, highlight }, selection, controller);
  useCanvasLabel(label, labelRef, canvasRef);
  useCancelledFocus(scene.statusCancelled, noticesRef);
  const callouts = useCallouts({
    areas,
    areaCallouts,
    areaLabels,
    highlightOn,
    activeTextureId: textureSwitch,
    activeEntry,
    showsModel: !unavailable && !failed,
    controller,
    canvasRef,
  });
  const { offeredTexture } = callouts;
  // #455 (MOD-035): the areas texture over the main one – offered with a texture switch, never in a quiz.
  const partsAllowed = partsTextureAllowed(props) && !!activeEntry?.mainTextureUrl;
  const { shownMode: shownPartsMode, note: partsNote } = usePartsTextureSync(parts, {
    controller,
    allowed: partsAllowed,
    areas,
    activeModelId,
    activeTextureId,
  });
  useSelectionDrops(props, selection, latestRef);
  useSceneSync(scene, { models, activeModelId, activeTextureId, highlight, correctArea, highlightOn });
  const { onFocus, onBlur } = useFocusKeeping(scene, noticesRef, canvasRef);

  // #268 "Zaměřit oblast". A result without an answer has the correct area only; it is here only when the answers may be shown.
  const focusable = highlight ?? correctArea ?? null;
  const canFocusArea = !!controller && !!activeModelId && !!focusable && !scene.contextLost;
  const focusArea = () => focusSelectedArea(controller, activeModelId, focusable);
  // #1001: the same area chosen once more (in the list or on its label) brings the camera back to it.
  const chooseArea = (area: ViewerArea | null) => {
    if (area && highlight && area.textureId === highlight.textureId && area.color === highlight.color) focusArea();
    selectArea(area);
  };

  const redraw = () => {
    if (!scene.redraw()) return;
    selection.setFailedHighlight(null);
    selection.setUnmatchedPick(false);
    parts.forget();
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
  // A chosen area that needs a texture which is not there is not said to be shown without saying so.
  const notHighlighted =
    !!highlight &&
    highlightOn !== 'shown' &&
    [activeEntry?.mainTextureUrl, activeEntry?.textures?.find((t) => t.id === highlight.textureId)?.url].some(
      (url) => !!url && scene.isMissing(url),
    );
  const rowTexture = selectionTexture(highlight, areas, areaLabels, offeredTexture);
  const selectionName = selectedText(highlight, rowTexture ? [] : offeredAreas(areas, offeredTexture), areaLabels, t);
  // A click that hit no area is said beside what stays selected (#668), and so is why that one is not drawn.
  const notDrawn = notHighlighted
    ? t('areas.notHighlighted')
    : selection.highlightFailed
      ? t('areas.highlightFailed')
      : null;
  const rowText = selectionName && notDrawn ? `${selectionName} ${notDrawn}` : selectionName;
  const rowNote = selection.unmatchedPick ? t('areas.picked') : null;
  // The panel "Textura a oblasti" (#668): the texture switch of a host that has one and the areas of the shown texture.
  const { offered, choices, noNamedAreas } = specimen({
    areas,
    listHidden: props.areaList === 'hidden',
    offeredTexture,
    textures,
    switching: !!onTextureChange,
  });
  const chooseFromList = (area: ViewerArea) => {
    chooseArea(area);
    // On a phone the panel closes, so the model shows; the row says what was chosen and takes the focus.
    if (panelRef.current?.closeOnPhone()) rowRef.current?.focus();
  };
  /** Where the focus goes when a button of the row goes away: the list of areas, else the scene. */
  const focusAfterRow = useCallback(() => {
    if (!panelRef.current?.focusAreas()) canvasRef.current?.focus();
  }, [panelRef]);
  // Drawn on the main texture while another one is chosen: the panel says so (#668); not where it is not drawn (#808).
  const selectionReturnsTo =
    selectionName &&
    !notHighlighted &&
    highlightOn === 'main' &&
    activeTextureId !== null &&
    activeEntry?.mainTextureUrl
      ? textures.find((texture) => texture.id === activeTextureId)?.label
      : undefined;
  // The button of the panel says the chosen area; a quiz has only its letter (MOD-040).
  const selectedAreaName = highlight
    ? areaText(findArea(areas, highlight.textureId, highlight.color) ?? highlight, areaLabels)
    : '';
  const panel =
    choices || offered.length > 0 || noNamedAreas ? (
      <SpecimenPanel
        ref={panelRef}
        selected={highlight && selectedAreaName ? { name: selectedAreaName, color: highlight.color } : undefined}
        textureName={textures.find((texture) => texture.id === activeTextureId)?.label}
        wide={stageWide}
        aside={aside === 'panel'}
        onChoose={(opened) => choose('panel', opened)}
        narrow={narrow}
        below={narrow ? belowPanel : null}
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

  return (
    <div
      className={styles.viewer}
      data-viewer-state={scene.state}
      data-rendered-model={scene.renderedModelId ?? undefined}
      aria-busy={loading}
    >
      <div
        ref={attachFullscreenRoot}
        className={styles.fullscreenRoot}
        data-fullscreen-root=""
        data-fullscreen={fullscreen.mode ?? undefined}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {/* Before the stage: read and reached where it is drawn (#614). One element in and out of fullscreen, so an
          alert is not announced again and a focused Retry stays. */}
        <div ref={noticesRef} className={styles.notices}>
          <ViewerNotices scene={scene} onRedraw={redraw} onRetry={() => onRetry(selection.selected)} />
        </div>
        {/* Keyboard shortcuts for the whole stage (onStageKey); the canvas itself is the focusable application. */}
        <div
          className={styles.stage}
          data-tip-bounds=""
          data-fullscreen={fullscreen.mode ?? undefined}
          onKeyDown={(event) => onStageKey(event, { actions, focusArea, callouts, fullscreen })}
          // The stage clips (overflow: hidden), which still lets the browser scroll it to bring a focused element into
          // view: a view cube face turned away reaches past the edge, and tabbing to it shifted the whole stage.
          onScroll={(event) => {
            event.currentTarget.scrollTop = 0;
            event.currentTarget.scrollLeft = 0;
          }}
        >
          <div ref={canvasHostRef} className={styles.canvasHost} inert={lost} />
          {callouts.available && callouts.on && !lost ? (
            <AreaCallouts
              controller={controller}
              modelId={activeModelId}
              ready={!!activeModelId && scene.renderedModelId === activeModelId}
              areas={callouts.list}
              selected={highlight ?? null}
              onSelect={chooseArea}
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
              <Button variant="secondary" onPress={scene.cancel}>
                {t('progress.cancel')}
              </Button>
            </div>
          ) : null}
          {/* Over the model, after the canvas in the DOM: the left rail (the panel of textures and areas, then
            "Vzhled"; one column, so they never overlap), the view cube top right, the row of the selection at the
            bottom, the camera panel bottom right. On a phone the row and the rail lie below the model (CSS), and come
            after the cube here too: Tab follows what is seen (#668). Keys move them without making them anew. */}
          {/* No box of its own beside the model. On a phone it is what lies below it: the row of the selection, then one
            bar of buttons (the choice of texture and area, "Vzhled", the labels, the controls, full screen, the help) and
            what they open. */}
          <div className={styles.dock} data-viewer-dock="">
            {arrange(narrow, {
              rail: (
                <div key="rail" ref={railRef} className={styles.rail} data-scene-overlay="" inert={toolsOff}>
                  {panel}
                  <AppearancePanel
                    maskOpacity={scene.maskOpacity}
                    onMaskOpacityChange={(opacity) => scene.changeOpacity(opacity, highlight)}
                    onBackgroundChange={scene.changeBackground}
                    ref={appearanceRef}
                    aside={aside === 'appearance'}
                    below={narrow ? belowAppearance : null}
                    onChoose={(opened) => choose('appearance', opened)}
                    {...(callouts.available ? { callouts: { pressed: callouts.on, onToggle: callouts.toggle } } : {})}
                    {...(partsAllowed && !unavailable && !failed
                      ? { partsTexture: { mode: shownPartsMode, onChange: parts.change, note: partsNote } }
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
                  failed={!!notDrawn}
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
              below={narrow ? belowControls : null}
              fullscreen={{ active: fullscreen.active, onToggle: () => void fullscreen.toggle() }}
              {...(toolsOff
                ? {}
                : {
                    help: {
                      content: <ControlHelp callouts={callouts.available} orientation={orientation} />,
                      container: fullscreen.mode ? fullscreenRoot : null,
                    },
                  })}
            />
            <div ref={setBelowPanel} className={styles.below} inert={toolsOff} />
            <div ref={setBelowAppearance} className={styles.below} inert={toolsOff} />
            <div ref={setBelowControls} className={styles.below} />
          </div>
          {/* The viewer's live regions live in the stage, so they keep speaking in fullscreen, where the rest of the
            page is hidden (native) or inert (the fallback) (#268). Each is mounted before its text
            changes, so screen readers announce the loading phases and the availability; the "not available" notice
            itself is silent. */}
          <p className={styles.visuallyHidden} role="status" data-testid="progress-status">
            {loading && progress ? phaseText : ''}
          </p>
          <p className={styles.visuallyHidden} role="status" data-testid="availability-status">
            {unavailable ? t('unavailable.title') : ''}
          </p>
        </div>
        {/* The canvas's short description; the whole help is in the panel of the "?" button (#857). */}
        <p id={hintId} className={styles.visuallyHidden}>
          {noKeyboard ? t('scene.hintTouch') : t('scene.hint')}
        </p>
        {fullscreen.active && props.fullscreenContent ? (
          <FullscreenContent onFocusLost={() => canvasRef.current?.focus()}>
            {props.fullscreenContent}
          </FullscreenContent>
        ) : null}
      </div>

      <SelectionLegend shown={highlightOn === 'shown' && scene.onScreen} selected={!!highlight} />
      <CorrectAreaNote
        areas={areas}
        correctArea={correctArea}
        areaLabels={areaLabels}
        onModel={scene.onScreen}
        failed={selection.highlightFailed}
        // With an area of the student's own, "Zaměřit oblast" is that one's: the correct one has its own.
        {...(highlight && controller && !toolsOff ? { onShow: () => void controller.focusCorrectArea() } : {})}
      />
    </div>
  );
}
