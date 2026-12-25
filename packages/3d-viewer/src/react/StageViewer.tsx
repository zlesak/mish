import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../scene/ThreeJSScene';
import { createStageControl, type StageProjection } from '../scene/StageControl';
import type { StageShot, Vec3 } from '../scene/stagePose';
import { hexColorMatch } from '../scene/textureMask';
import { ViewerController } from '../scene/ViewerController';
import { reportLoadFailure, reportViewerFailure, watchContextLoss } from './reportFailure';
import styles from './StageViewer.module.css';
import { isWebGL2Available } from './webgl';

/** An area of the model: its colour in the areas texture. */
export interface StageArea {
  key: string;
  /** `#rrggbb` */
  color: string;
  /**
   * Places on the area that face different ways, the overall one first, prepared with the model: a label stands on the
   * one the camera sees best. Without them the viewer computes one place from the areas texture.
   */
  spots?: readonly Anchor[] | undefined;
}

/** A label's place: an area of the model, or a point with its normal. */
export interface StageViewerAnchor {
  id: string;
  area?: string | undefined;
  point?: Vec3 | undefined;
  normal?: Vec3 | undefined;
  /** Hide it also behind another part of the model. */
  occlude?: boolean | undefined;
}

export interface StageViewerProps {
  /** The model file (GLB, glTF or OBJ) and its main texture; public files of the release, so no token. */
  model: { url: string; textureUrl?: string | undefined };
  areas?: { textureUrl: string; list: readonly StageArea[] } | undefined;
  /** What the camera shows; it flies to each new shot (jumps with reduced motion). */
  shot: StageShot;
  /** The area drawn over the model. */
  highlight?: string | null | undefined;
  /** All areas in their colours over the model (wins over `highlight`). */
  paintAll?: boolean | undefined;
  /** Points on the model whose canvas position is reported every frame (`onProject`). */
  anchors?: readonly StageViewerAnchor[] | undefined;
  onProject?: ((projections: ReadonlyMap<string, StageProjection>) => void) | undefined;
  /** A click on the model, with the key of the area there (`null` = no area). */
  onPick?: ((area: string | null) => void) | undefined;
  /** Accessible name of the canvas; with it Tab (not a click) focuses the canvas and the arrow keys turn the model. */
  label?: string | undefined;
  /** The model is on screen and its first frame drawn: the host may swap its poster for the canvas. */
  onReady?: (() => void) | undefined;
  /** Nothing can be shown (download or parse failure, no WebGL 2): the host keeps its poster. */
  onError?: ((error: unknown) => void) | undefined;
  /** WebGL 2 probe; replaceable in tests. */
  detectWebGL2?: (() => boolean) | undefined;
}

const MODEL_ID = 'stage';
const AREAS_ID = 'areas';
/** Radians per pixel dragged. */
const DRAG_YAW = 0.009;
const DRAG_PITCH = 0.006;
const KEYS: Record<string, readonly [number, number]> = {
  ArrowLeft: [0.25, 0],
  ArrowRight: [-0.25, 0],
  ArrowUp: [0, 0.2],
  ArrowDown: [0, -0.2],
};

type Anchor = { point: Vec3; normal: Vec3 };

/** The spot facing the camera most; the current one stays while the camera still sees it well. */
function facingSpot(spots: readonly Anchor[], camera: Vec3, current: Anchor | undefined): Anchor {
  const facing = ({ point, normal }: Anchor) => {
    const d = [camera[0] - point[0], camera[1] - point[1], camera[2] - point[2]] as const;
    return (d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2]) / (Math.hypot(...d) || 1);
  };
  if (current && spots.includes(current) && facing(current) > 0.35) return current;
  return spots.reduce((best, spot) => (facing(spot) > facing(best) ? spot : best));
}

/**
 * The landing page's stage (#295, #611): a bare canvas with one model that the page's shots frame and highlight. A drag
 * or the arrow keys turn it; a vertical swipe still scrolls the page and the wheel is not captured. It fills the
 * positioned box it is put in, which the host reserves. Rendering stops while the stage is out of view.
 */
export function StageViewer(props: StageViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef(props);
  useEffect(() => {
    latestRef.current = props;
  });
  const controllerRef = useRef<ViewerController | null>(null);
  const areaAnchorsRef = useRef(new Map<string, Anchor>());
  const [shown, setShown] = useState(false);
  const [anchored, setAnchored] = useState(false);
  const jumpedRef = useRef(false);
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
      noAreaFocus: true,
      createStage: createStageControl,
      getPickAreas: () => (latestRef.current.areas?.list ?? []).map(({ color }) => ({ textureId: AREAS_ID, color })),
      getAreas: () => (latestRef.current.areas?.list ?? []).map(({ color }) => ({ textureId: AREAS_ID, color })),
      onAreaPicked: ({ color }) => {
        const area = latestRef.current.areas?.list.find((a) => hexColorMatch(a.color, color));
        latestRef.current.onPick?.(area?.key ?? null);
      },
      onError: (error) => {
        if (live && !failed) reportLoadFailure(error);
        failed = true;
        latestRef.current.onError?.(error);
      },
    });
    let stopFrames: () => void = () => undefined;
    let observer: IntersectionObserver | null = null;
    const events = new AbortController();
    // A lost graphics context leaves an empty canvas: the host shows its poster instead.
    canvas.addEventListener('webglcontextlost', () => latestRef.current.onError?.(new Error('WebGL context lost')), {
      signal: events.signal,
    });
    const on = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void) =>
      canvas.addEventListener(type, listener, { signal: events.signal });
    // A click must not take the focus: the arrow keys would turn the model instead of scrolling the page. Tab does.
    on('mousedown', (event) => event.preventDefault());
    let from: { x: number; y: number } | null = null;
    on('pointerdown', (event) => {
      from = { x: event.clientX, y: event.clientY };
      canvas.setPointerCapture?.(event.pointerId);
    });
    on('pointermove', (event) => {
      if (!from) return;
      controller.getStage()?.turn(-(event.clientX - from.x) * DRAG_YAW, (event.clientY - from.y) * DRAG_PITCH);
      from = { x: event.clientX, y: event.clientY };
    });
    const release = () => {
      from = null;
    };
    on('pointerup', release);
    on('pointercancel', release);
    on('keydown', (event) => {
      const turn = KEYS[event.key];
      if (!turn || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      controller.getStage()?.turn(turn[0], turn[1]);
    });

    void (async () => {
      await controller.init(canvas);
      if (!live || failed) return;
      // Taken from the first moment: the orbit controls would block a vertical swipe while the model loads.
      controller.getStage()?.take();
      const { model, areas } = latestRef.current;
      controller.sync(
        [
          {
            id: MODEL_ID,
            url: model.url,
            main: true,
            mainTextureUrl: model.textureUrl ?? null,
            textures: areas ? [{ id: AREAS_ID, url: areas.textureUrl }] : [],
          },
        ],
        { activeModelId: MODEL_ID },
      );
      await controller.idle();
      const stage = controller.getStage();
      if (!live || failed || !stage || !controller.getDebugState().sceneContainsCurrentModelLoader) {
        if (live && !failed) {
          const error = new Error('the stage model was not drawn');
          reportLoadFailure(error);
          latestRef.current.onError?.(error);
        }
        return;
      }
      controllerRef.current = controller;
      setShown(true);
      const points = new Map<string, { anchor: Anchor; occlude: boolean }>();
      stopFrames = stage.onFrame(() => {
        const { anchors = [], onProject } = latestRef.current;
        if (!onProject) return;
        const projections = new Map<string, StageProjection>();
        for (const { id, area, point, normal, occlude } of anchors) {
          const spots = area ? latestRef.current.areas?.list.find((a) => a.key === area)?.spots : undefined;
          const found = spots?.length
            ? facingSpot(spots, stage.cameraPosition(), points.get(id)?.anchor)
            : area
              ? areaAnchorsRef.current.get(area)
              : point && normal
                ? { point, normal }
                : undefined;
          if (!found) continue;
          // One object per label and place: the stage keeps its ray test under it.
          let known = points.get(id);
          if (!known || known.anchor !== found) {
            known = { anchor: found, occlude: !!occlude };
            if (area) points.set(id, known);
          }
          projections.set(id, stage.project(area ? known.anchor : { ...found, occlude }));
        }
        onProject(projections);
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
      if (!live) return;
      host.classList.add(styles.ready ?? '');
      latestRef.current.onReady?.();
      const list = latestRef.current.areas?.list;
      if (!list?.length) return;
      // Prepared spots spare reading the whole areas texture on the main thread.
      if (list.every((area) => area.spots?.length)) {
        areaAnchorsRef.current = new Map(list.map(({ key, spots }) => [key, spots![0]!]));
        setAnchored(true);
        return;
      }
      const computed = await controller.computeAreaAnchors(MODEL_ID, AREAS_ID, list, events.signal);
      if (!live || !computed) return;
      areaAnchorsRef.current = new Map(computed.map(({ key, point, normal }) => [key, { point, normal }]));
      setAnchored(true);
    })();

    const cache = areaAnchorsRef;
    return () => {
      live = false;
      events.abort();
      stopFrames();
      observer?.disconnect();
      unwatchContext();
      controllerRef.current = null;
      cache.current = new Map();
      jumpedRef.current = false;
      setShown(false);
      setAnchored(false);
      controller.dispose();
      canvas.remove();
      host.classList.remove(styles.ready ?? '');
    };
  }, []);

  const { shot, label, highlight = null, paintAll = false, model, areas } = props;

  useEffect(() => {
    const canvas = hostRef.current?.querySelector('canvas');
    if (!canvas || !label) return;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);
  }, [label, shown]);

  // Only a shot that differs: the host may build the same one on every render.
  const wanted = JSON.stringify(shot);
  useEffect(() => {
    const stage = controllerRef.current?.getStage();
    if (!shown || !stage) return;
    const next = JSON.parse(wanted) as StageShot;
    const anchor = next.area ? areaAnchorsRef.current.get(next.area) : undefined;
    // An area whose anchor is not computed yet: the camera waits for it where it is (the first shot needs a place).
    if (next.area && !anchor && jumpedRef.current) return;
    stage.setShot(next, { jump: !jumpedRef.current || prefersReducedMotion(), anchor });
    jumpedRef.current = true;
  }, [wanted, shown, anchored]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!shown || !controller) return;
    const painted = paintAll && !!areas;
    const color = painted ? undefined : areas?.list.find((area) => area.key === highlight)?.color;
    controller.setPartsTextureMode(painted ? 'over-main' : 'as-is');
    controller.sync(
      [
        {
          id: MODEL_ID,
          url: model.url,
          main: true,
          mainTextureUrl: model.textureUrl ?? null,
          textures: areas ? [{ id: AREAS_ID, url: areas.textureUrl }] : [],
        },
      ],
      {
        activeModelId: MODEL_ID,
        textureId: painted ? AREAS_ID : null,
        highlight: color ? { textureId: AREAS_ID, color } : null,
      },
    );
  }, [shown, highlight, paintAll, model.url, model.textureUrl, areas]);

  return <div ref={hostRef} className={styles.host} />;
}
