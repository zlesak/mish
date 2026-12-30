import {
  Component,
  createElement,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import type { StageShot, StageViewerProps } from '@mish/3d-viewer';
import { useTranslation } from '@mish/i18n';
import { noteFailedLoad } from '@mish/ui/app-header';
import { StageCallout } from '@mish/ui/stage-callout';
import { reportBoundaryError } from '../observability/rum';
import { arrangeLabels, COVERS_STAGE } from './arrangeLabels';
import type { Poster, StageSource, Vec3 } from './stage';
import { watchStage } from './stageGate';
import { useHydrated, WIDE } from './useStory';
import styles from './StageView.module.css';

// The viewer and `three` come in only here, after the gate (stageGate.ts): this import() is the one place of the shell
// that refers to them, so the first load of `/` has none of their code (budgets.spec.ts).
// A viewer whose code does not load leaves the poster, like any other failure of the live model. It is asked for again,
// once, by the next visit of the page (#879): `React.lazy` would keep the failure for good.
const lazyViewer = () =>
  lazy(() =>
    import('@mish/3d-viewer')
      // In two steps: after a failed load a module may be half built, and then reading its export throws.
      .then((module): { default: ComponentType<StageViewerProps> } => ({ default: module.StageViewer }))
      .catch((error: Error): { default: ComponentType<StageViewerProps> } => {
        reportBoundaryError(error);
        noteFailedLoad(error);
        StageViewer = lazyViewer();
        return { default: ({ onError }) => <Unloaded error={error} onError={onError} /> };
      }),
  );
let StageViewer = lazyViewer();

function LiveStage(props: StageViewerProps) {
  // The one of this mount, so a viewer that failed is not asked for again by a render. The boundary is inside: state of
  // a component that suspends before it is on the page does not last.
  const [Current] = useState(() => StageViewer);
  return (
    <StageBoundary onError={props.onError}>
      <Suspense fallback={null}>{createElement(Current, props)}</Suspense>
    </StageBoundary>
  );
}

/** What the viewer throws while it renders, e.g. half built as above, ends like its code not coming: never the page. */
class StageBoundary extends Component<
  { onError: StageViewerProps['onError']; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    reportBoundaryError(error);
    noteFailedLoad(error);
    this.props.onError?.(error);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Unloaded({ error, onError }: { error: Error; onError: StageViewerProps['onError'] }) {
  useEffect(() => onError?.(error), [error, onError]);
  return null;
}

export interface StageLabelSpec {
  readonly id: string;
  readonly text: string;
  readonly area?: string | undefined;
  readonly point?: Vec3 | undefined;
  readonly normal?: Vec3 | undefined;
  readonly side: 'left' | 'right';
  readonly letter?: 'open' | 'right' | 'wrong' | undefined;
}

type Projection = { x: number; y: number; visible: boolean };

interface StageViewProps {
  source: StageSource;
  shot: StageShot;
  highlight: string | null;
  paintAll: boolean;
  labels: readonly StageLabelSpec[];
  /** The labels on the poster of each layout: those of the first shot. */
  posterLabels: { wide: readonly StageLabelSpec[]; narrow: readonly StageLabelSpec[] };
  label: string;
  onPick: (area: string | null) => void;
  /** There will be no live model here (less data, no WebGL 2, a failure): the poster stays. */
  onUnavailable: () => void;
  /** The live model is drawn and can be clicked. */
  onLive: () => void;
  /** What the stage says about a live model the choices wait for, or no longer wait for; null = nothing. */
  status?: string | null;
}

/**
 * Labels of one layout's poster, at percentages of the picture. The place is written to the element once the page runs
 * (no inline style in the pre-rendered markup, CSP) and the label is shown only after the page has arranged it
 * (arrangeLabels.ts): unarranged, a name may run over the edge or over a point. Plain HTML: WebKit misplaces HTML that
 * stands in an SVG.
 */
function PosterLabels({
  className,
  picture,
  specs,
}: {
  className: string | undefined;
  picture: Poster;
  specs: readonly StageLabelSpec[];
}) {
  return (
    <div className={className}>
      {picture.labels.map(({ id, x, y }) => {
        const spec = specs.find((label) => label.id === id);
        return spec ? (
          <StageCallout
            key={id}
            data-callout
            data-poster-label
            data-side={spec.side}
            side={spec.side}
            lift="up"
            text={spec.text}
            visible={false}
            ref={(element) => {
              element?.style.setProperty('left', `${x}%`);
              element?.style.setProperty('top', `${y}%`);
            }}
          />
        ) : null;
      })}
    </div>
  );
}

/**
 * The stage of the landing page (#295, #611): a dark panel with a grid of plus signs and a model on it. It first shows a
 * poster (the picture of the model as the viewer first draws it) with its labels: that is all the first load and the
 * pre-render have, and what stays without WebGL 2, on a failure or on a slow connection. Once the page has loaded, the
 * browser is idle and the stage is on screen (stageGate.ts) the viewer is fetched and takes the poster's place.
 */
export function StageView({
  source,
  shot,
  highlight,
  paintAll,
  labels,
  posterLabels,
  label,
  onPick,
  onUnavailable,
  onLive,
  status = null,
}: StageViewProps) {
  const { t } = useTranslation('landing');
  const hydrated = useHydrated();
  const message = hydrated ? status : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const posterRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const elementsRef = useRef(new Map<string, HTMLDivElement>());
  const [armed, setArmed] = useState(false);
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);

  const unavailableRef = useRef(onUnavailable);
  useEffect(() => {
    unavailableRef.current = onUnavailable;
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return watchStage(
      root,
      () => setArmed(true),
      undefined,
      () => unavailableRef.current(),
    );
  }, []);

  const onError = useCallback((error: unknown) => {
    // No message on the landing page: the poster stays (a visitor needs nothing here).
    console.debug('landing stage: the live model is not shown', error);
    setFailed(true);
    setLive(false);
    unavailableRef.current();
  }, []);

  /** The labels follow their points on the model: positions are written straight to the elements, not through React. */
  const onProject = useCallback((projections: ReadonlyMap<string, Projection>) => {
    for (const [id, p] of projections) {
      const element = elementsRef.current.get(id);
      if (!element) continue;
      element.style.left = `${(p.x * 100).toFixed(2)}%`;
      element.style.top = `${(p.y * 100).toFixed(2)}%`;
      element.toggleAttribute('data-behind', !p.visible);
    }
    if (rootRef.current && labelsRef.current) arrangeLabels(rootRef.current, labelsRef.current);
  }, []);

  // The labels of the poster are arranged by the page: again when the stage changes, when the text moves over it and
  // when the message over the stage comes or changes.
  useEffect(() => {
    const root = rootRef.current;
    const poster = posterRef.current;
    if (!root || !poster || live) return;
    const arrange = () => arrangeLabels(root, poster);
    const frame = requestAnimationFrame(arrange);
    window.addEventListener('scroll', arrange, { passive: true });
    window.addEventListener('resize', arrange);
    void document.fonts?.ready.then(arrange);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', arrange);
      window.removeEventListener('resize', arrange);
    };
  }, [live, message]);

  const showViewer = armed && !failed;
  return (
    <div ref={rootRef} className={styles.stage} data-stage={live ? 'live' : 'poster'}>
      {source.posters ? (
        <div ref={posterRef} className={styles.poster} aria-hidden="true">
          <div className={styles.frame}>
            {/* One picture, so only the layout's own file is fetched, and at once: it is the largest paint. */}
            <picture>
              <source media={WIDE} srcSet={source.posters.wide.src} />
              <img
                className={styles.posterImage}
                src={source.posters.narrow.src}
                alt=""
                fetchPriority="high"
                decoding="async"
              />
            </picture>
            <PosterLabels className={styles.labelsWide} picture={source.posters.wide} specs={posterLabels.wide} />
            <PosterLabels className={styles.labelsNarrow} picture={source.posters.narrow} specs={posterLabels.narrow} />
          </div>
        </div>
      ) : null}
      {showViewer ? (
        <LiveStage
          model={source.model}
          areas={source.areas}
          shot={shot}
          highlight={highlight}
          paintAll={paintAll}
          anchors={labels}
          onProject={onProject}
          onPick={onPick}
          label={label}
          // The gate has probed WebGL 2 already (once, when idle).
          detectWebGL2={() => true}
          onReady={() => {
            setLive(true);
            onLive();
          }}
          onError={onError}
        />
      ) : null}
      {showViewer ? (
        <div ref={labelsRef} className={styles.labels} aria-hidden="true">
          {labels.map((spec) => (
            <StageCallout
              key={`${spec.id}-${spec.text}`}
              data-callout
              data-side={spec.side}
              data-letter={spec.letter}
              className={spec.letter ? `${styles.letter} ${styles[spec.letter]}` : styles.name}
              side={spec.side}
              lift="up"
              line={!spec.letter}
              text={spec.letter === 'right' ? `${spec.text} ✓` : spec.letter === 'wrong' ? `${spec.text} ✕` : spec.text}
              ref={(element) => {
                if (element) elementsRef.current.set(spec.id, element);
                else elementsRef.current.delete(spec.id);
              }}
            />
          ))}
        </div>
      ) : null}
      {/* Always there, so that a screen reader says the text when it comes; over the stage, so nothing moves. */}
      <p role="status" className={styles.loading} {...(message ? { [COVERS_STAGE]: true } : {})}>
        {message}
      </p>
      {live ? (
        // Only what can be done: without a live model there is nothing to turn.
        <p className={styles.hint} aria-hidden="true" {...{ [COVERS_STAGE]: true }}>
          {t('stage.hint')}
        </p>
      ) : null}
    </div>
  );
}
