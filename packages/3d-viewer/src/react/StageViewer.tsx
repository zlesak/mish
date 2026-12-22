import { useEffect, useRef } from 'react';
import { FLIGHT_MS } from '../scene/CameraActions';
import { prefersReducedMotion } from '../scene/ThreeJSScene';
import { ViewerController } from '../scene/ViewerController';
import type { StageAnchor, StageProjection } from '../scene/StageControl';
import { reportLoadFailure, reportViewerFailure, watchContextLoss } from './reportFailure';
import styles from './StageViewer.module.css';
import { isWebGL2Available } from './webgl';

export interface StageViewerAnchor extends StageAnchor {
  id: string;
}

export interface StageViewerProps {
  /** The model file (GLB, glTF or OBJ) and its main texture; public files of the release, so no token. */
  model: { url: string; textureUrl?: string };
  /** Points on the model whose canvas position is reported every frame (`onProject`). */
  anchors?: readonly StageViewerAnchor[];
  onProject?: (projections: ReadonlyMap<string, StageProjection>) => void;
  /** Camera height above the horizon and distance relative to the fitted one (smaller = a larger model). */
  view?: { tiltDegrees?: number; distanceScale?: number };
  /** Seconds for one turn of the self-rotation; `null` = the model does not turn by itself (reduced motion). */
  secondsPerTurn: number | null;
  /** The model is on screen and its first frame drawn: the host may swap its poster for the canvas. */
  onReady?: () => void;
  /** Nothing can be shown (download or parse failure, no WebGL 2): the host keeps its poster. */
  onError?: (error: unknown) => void;
  /** WebGL 2 probe; replaceable in tests. */
  detectWebGL2?: () => boolean;
}

const MODEL_ID = 'stage';

/**
 * The landing page's stage (#295): a bare canvas with one model that turns slowly by itself and can be turned around its
 * vertical axis by a horizontal drag. No panels, no cube, no keyboard focus (the canvas has no tab stop and the host
 * hides the stage from assistive technology: it is a demo, not a tool); a vertical swipe still scrolls the page and the
 * wheel is not captured. It fills the positioned box it is put in, which the host reserves, so showing it shifts nothing.
 * Rendering stops while the stage is out of view.
 */
export function StageViewer(props: StageViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef(props);
  useEffect(() => {
    latestRef.current = props;
  });

  const noWebglReportedRef = useRef(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const { detectWebGL2 = isWebGL2Available } = latestRef.current;
    if (!detectWebGL2()) {
      if (!noWebglReportedRef.current) reportViewerFailure('webgl-unavailable');
      noWebglReportedRef.current = true;
      latestRef.current.onError?.(new Error('WebGL 2 is not available'));
      return;
    }
    let live = true;
    let failed = false;
    const canvas = document.createElement('canvas');
    canvas.className = styles.canvas ?? '';
    host.append(canvas);
    const unwatchContext = watchContextLoss(canvas);
    const controller = new ViewerController({
      // The host shows its poster on a failure, so the failed operation is logged at debug level only.
      quietErrors: true,
      onError: (error) => {
        if (live && !failed) reportLoadFailure(error);
        failed = true;
        latestRef.current.onError?.(error);
      },
    });
    let stopFrames: () => void = () => undefined;
    let observer: IntersectionObserver | null = null;
    let flight: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      await controller.init(canvas);
      if (!live || failed) return;
      // Locked from the first moment: OrbitControls starts with `touch-action: none` and zoom, pan and tilt on, which
      // would block a vertical swipe over the stage while the model loads (for good if the download stalls) and let a
      // pinch move the camera before the final view. The canvas also takes no pointer events until it is shown.
      controller.getStage()?.lockToHorizontalTurn();
      const { model, secondsPerTurn } = latestRef.current;
      controller.sync([{ id: MODEL_ID, url: model.url, main: true, mainTextureUrl: model.textureUrl ?? null }], {
        activeModelId: MODEL_ID,
      });
      await controller.idle();
      const state = controller.getDebugState();
      const stage = controller.getStage();
      if (!live || failed || !stage || !state.sceneContainsCurrentModelLoader) {
        if (live && !failed) {
          const error = new Error('the stage model was not drawn');
          reportLoadFailure(error);
          latestRef.current.onError?.(error);
        }
        return;
      }
      // The camera flies to its framing after the model is shown (a jump with reduced motion): the poster is swapped for
      // the canvas only when that is done, so the model does not grow on screen and starts turning from the poster's view.
      if (!prefersReducedMotion())
        await new Promise<void>((resolve) => {
          flight = setTimeout(resolve, FLIGHT_MS + 100);
        });
      if (!live || failed) return;
      stage.lockToHorizontalTurn(latestRef.current.view);
      stopFrames = stage.onFrame(() => {
        const { anchors = [], onProject } = latestRef.current;
        if (!onProject || anchors.length === 0) return;
        onProject(new Map(anchors.map((anchor) => [anchor.id, stage.project(anchor)])));
      });
      if (typeof IntersectionObserver !== 'undefined') {
        observer = new IntersectionObserver((entries) => {
          const last = entries[entries.length - 1];
          if (last) stage.setPaused(!last.isIntersecting);
        });
        observer.observe(host);
      }
      // One more frame so the canvas is not shown empty, then the host swaps its poster for it.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (live) {
        host.classList.add(styles.ready ?? '');
        latestRef.current.onReady?.();
        stage.autoRotate(secondsPerTurn);
      }
    })();

    return () => {
      live = false;
      clearTimeout(flight);
      stopFrames();
      observer?.disconnect();
      unwatchContext();
      controller.dispose();
      canvas.remove();
      host.classList.remove(styles.ready ?? '');
    };
  }, []);

  return <div ref={hostRef} className={styles.host} />;
}
