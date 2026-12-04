import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { ModelPreview } from './ModelPreview';
import { POSTER_SIZE, type HeroStageModel, type StageLabel } from './stage';
import { watchStage } from './stageGate';
import styles from './HeroStage.module.css';

// The viewer and `three` come in only here, after the gate (stageGate.ts): this import() is the one place of the shell
// that refers to them, so the first load of `/` has none of their code (budgets.spec.ts).
const StageViewer = lazy(() => import('@mish/3d-viewer').then((module) => ({ default: module.StageViewer })));

type Projection = { x: number; y: number; visible: boolean };

/** A label: the red point, the white line and the chip, the same markup on the poster and on the live model. */
function Callout({
  label,
  text,
  visible,
  ref,
}: {
  label: StageLabel;
  text: string;
  visible?: boolean;
  ref?: (element: HTMLDivElement | null) => void;
}) {
  return (
    <div
      ref={ref}
      className={`${styles.label} ${label.side === 'left' ? styles.left : styles.right} ${label.lift === 'up' ? styles.up : styles.down}`}
      data-visible={visible ? 'true' : 'false'}
    >
      <span className={styles.dot} />
      <span className={styles.line} />
      <span className={styles.chip}>{text}</span>
    </div>
  );
}

/**
 * The stage of the landing page (#295): a dark panel with a grid of plus signs and a model on it, with a few labelled
 * regions. It first shows a poster (the picture of the model as the viewer first draws it, or the drawing when there is
 * none) with the labels on it: that is all the first load and the pre-render have, and what stays without WebGL 2, on a
 * failure or on a slow connection. Once the page has loaded, the browser is idle and the stage is on screen
 * (stageGate.ts) the viewer is fetched and, when its first frame is drawn, takes the poster's place in the same box (no
 * shift). Decorative like the drawing it replaces: hidden from assistive technology, nothing on it takes focus.
 */
export function HeroStage({ stage, hint }: { stage: HeroStageModel; hint: string }) {
  const { t } = useTranslation('shell');
  const rootRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef(new Map<string, HTMLDivElement>());
  const [armed, setArmed] = useState(false);
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [secondsPerTurn] = useState(() =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? null
      : stage.secondsPerTurn,
  );

  useEffect(() => {
    const root = rootRef.current;
    return root ? watchStage(root, () => setArmed(true)) : undefined;
  }, []);

  const onError = useCallback((error: unknown) => {
    // No message on the landing page: the poster stays (a visitor needs nothing here).
    console.debug('landing stage: the live model is not shown', error);
    setFailed(true);
  }, []);

  /** The labels follow their points on the model: positions are written straight to the elements, not through React. */
  const onProject = useCallback((projections: ReadonlyMap<string, Projection>) => {
    for (const [id, p] of projections) {
      const element = labelsRef.current.get(id);
      if (!element) continue;
      element.style.left = `${(p.x * 100).toFixed(2)}%`;
      element.style.top = `${(p.y * 100).toFixed(2)}%`;
      element.dataset['visible'] = p.visible ? 'true' : 'false';
    }
  }, []);

  const showViewer = armed && !failed;
  const names = { outer: t('landing.stage.outer'), top: t('landing.stage.top'), inner: t('landing.stage.inner') };
  const name = (label: StageLabel) => names[label.id];
  return (
    <div ref={rootRef} className={styles.stage} aria-hidden="true" data-stage={live && !failed ? 'live' : 'poster'}>
      <div className={styles.poster}>
        {stage.poster ? (
          <>
            <img
              className={styles.posterImage}
              src={stage.poster}
              width={POSTER_SIZE.width}
              height={POSTER_SIZE.height}
              alt=""
              fetchPriority="high"
              decoding="async"
            />
            {/* The poster's labels are the very same chips as the live ones, put at the label's point with percentages
                (SVG attributes: no inline style in the pre-rendered markup, CSP): a zero-sized foreignObject at the point
                holds the callout, whose size does not scale with the picture, so the swap changes nothing. */}
            <svg className={styles.posterLabels} focusable="false">
              {stage.labels.map((label) => (
                <foreignObject
                  key={label.id}
                  x={`${((label.poster.x / POSTER_SIZE.width) * 100).toFixed(2)}%`}
                  y={`${((label.poster.y / POSTER_SIZE.height) * 100).toFixed(2)}%`}
                  width="1"
                  height="1"
                  overflow="visible"
                >
                  <Callout label={label} text={name(label)} visible />
                </foreignObject>
              ))}
            </svg>
          </>
        ) : (
          <ModelPreview bare />
        )}
      </div>
      {showViewer ? (
        <Suspense fallback={null}>
          <StageViewer
            model={{ url: stage.model, textureUrl: stage.texture }}
            anchors={stage.labels.map(({ id, point, normal }) => ({ id, point, normal }))}
            onProject={onProject}
            view={stage.view}
            secondsPerTurn={secondsPerTurn}
            // The gate has probed WebGL 2 already (once, when idle).
            detectWebGL2={() => true}
            onReady={() => setLive(true)}
            onError={onError}
          />
        </Suspense>
      ) : null}
      {showViewer ? (
        <div className={styles.labels}>
          {stage.labels.map((label) => (
            <Callout
              key={label.id}
              label={label}
              text={name(label)}
              ref={(element) => {
                if (element) labelsRef.current.set(label.id, element);
                else labelsRef.current.delete(label.id);
              }}
            />
          ))}
        </div>
      ) : null}
      <span className={styles.hint}>{hint}</span>
    </div>
  );
}
