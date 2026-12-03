import type { PointerEvent as ReactPointerEvent } from 'react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Box, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import {
  ARIA_SHORTCUTS,
  FLIGHT_MS,
  SHORTCUT_LABELS,
  type CameraActions,
  type ViewPreset,
} from '../scene/CameraActions';
import {
  CUBE_DIRECTIONS,
  CUBE_FACES,
  DEFAULT_CAMERA_TURN,
  cubeNavigation,
  cubeTransform,
  faceTransform,
  viewTurn,
  type CameraTurn,
  type CubeDirection,
  type CubeNavigation,
} from './cubeGeometry';
import { TIP_DELAY_MS } from './useHoverIntent';
import { IconButton } from './ViewerControls';
import styles from './ModelViewer.module.css';

/** What the viewer tells the cube. */
export interface ViewCubeHandle {
  /**
   * The camera turned: the cube follows. Its `transform` is written straight to the DOM (no React render per frame);
   * React renders only when the turn changes where the arrows and edges lead (another face in front, face-on or not).
   */
  turn(turn: CameraTurn): void;
}

export interface ViewCubeProps {
  /** Camera operations of the scene; `null` before init (the faces, arrows and edges then do nothing). */
  actions: CameraActions | null;
  ref?: Ref<ViewCubeHandle>;
}

/** The control of the cube the caption describes: a face, an arrow or an edge. */
type CubeControl = `face:${ViewPreset}` | `arrow:${CubeDirection}` | `edge:${CubeDirection}`;

const ARROW_ICONS: Record<CubeDirection, LucideIcon> = {
  up: ChevronUp,
  left: ChevronLeft,
  right: ChevronRight,
  down: ChevronDown,
};

/** Where the last press is flying the camera, and for how long that is believed. */
interface Destination {
  turn: CameraTurn;
  /** `performance.now()` after which the flight is over, arrived or not. */
  until: number;
  /** How near the camera has come to it so far ({@link nearness}). */
  nearest: number;
}

/** How alike two orientations are: 1 the same, less the further apart. */
const nearness = (a: CameraTurn, b: CameraTurn) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);

const withoutEdge = (control: CubeControl | null) => (control?.startsWith('edge:') ? null : control);

const sameNavigation = (a: CubeNavigation, b: CubeNavigation) =>
  a.front === b.front && a.faceOn === b.faceOn && a.right === b.right && a.up === b.up;

/**
 * The view cube (VUI, replaces the four preset view buttons of #268): the model's axes as a small cube in the top
 * right corner of the scene, turned with the camera. Each face is a real button named by its axis ("Pohled z +X"); a
 * press flies the camera to look from that side (the orbit flight of the preset views, a jump with reduced motion).
 *
 * Faces turned away are hidden (`backface-visibility`) and take no clicks; only the buttons take pointer input, so a
 * drag next to the cube still turns the model. All six faces stay in the tab order (a fixed order, not one that changes
 * with the camera): a focused face may point away, so the cube shows its ring and a caption with the face's name and
 * key – the caption is visual only (`aria-hidden`), the name comes from `aria-label`, Escape hides it (WCAG 1.4.13).
 *
 * #280: looking straight at a face, no other face can be pressed – they are behind it. Two ways lead to the
 * neighbours, both named by the view they go to ("Vlevo: pohled z −X"):
 * - four arrow buttons around the cube, always there and in the tab order. From an oblique view they step from the
 *   nearest face (`cubeNavigation`), so a press always changes the view;
 * - the four edges of the face in front, as buttons while the view is face-on. They are pointer targets only: out of
 *   the tab order and hidden from assistive technology (the arrows are the same commands; the edges come and go with
 *   the camera), and they never take the focus on a press; an edge focused by other means hands the focus to its
 *   arrow, because it goes away as soon as the camera leaves the face.
 *
 * A step says which face it comes from (`view(preset, from)`): over the top or the bottom the camera arrives with
 * that face on the side it left by, so "up" then "down" comes back and "up" twice reaches the face behind. Pressed
 * while a flight is on its way, a step starts from the flight's destination: two quick presses are two steps.
 */
export function ViewCube({ actions, ref }: ViewCubeProps) {
  const { t } = useTranslation('viewer');
  const cubeRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef<CameraTurn>(DEFAULT_CAMERA_TURN);
  const arrowsRef = useRef<Partial<Record<CubeDirection, HTMLButtonElement | null>>>({});
  const [navigation, setNavigation] = useState(() => cubeNavigation(DEFAULT_CAMERA_TURN));
  const navigationRef = useRef(navigation);
  const destinationRef = useRef<Destination | null>(null);
  const flightTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [pointed, setPointed] = useState<CubeControl | null>(null);
  const [focused, setFocused] = useState<CubeControl | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // Collapsible like the camera panel: closed, only the toggle is left and the model is free.
  const [open, setOpen] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const pointTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = dismissed ? null : (focused ?? pointed);

  // On mount and whenever the cube comes back from collapsed: it shows the camera's current turn.
  useLayoutEffect(() => {
    if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turnRef.current);
  }, [open]);

  useEffect(() => () => clearTimeout(pointTimer.current), []);

  // The caption comes after the pointer has rested (not while it passes or drags), and a leave that is never reported
  // (the control goes away under a still pointer) is noticed as soon as the pointer is seen anywhere else.
  useEffect(() => {
    if (!pointed) return undefined;
    const forget = () => setPointed(null);
    const onMove = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || !rootRef.current?.contains(target)) forget();
    };
    document.addEventListener('pointermove', onMove);
    window.addEventListener('blur', forget);
    return () => {
      document.removeEventListener('pointermove', onMove);
      window.removeEventListener('blur', forget);
    };
  }, [pointed]);

  /** The destination of a flight still on its way, if there is one. */
  const flying = useCallback(() => {
    const destination = destinationRef.current;
    if (destination && performance.now() >= destination.until) destinationRef.current = null;
    return destinationRef.current;
  }, []);

  /**
   * Where the arrows and edges lead now – the one source of their names and of a press: the neighbours of a flight's
   * destination while it is on its way (a second quick press means "once more", and the name says so), else of the
   * view on screen. Whether the edges show is always what the screen shows. Renders only when something changed.
   */
  const navigate = useCallback(() => {
    const seen = cubeNavigation(turnRef.current);
    const destination = flying();
    const next = destination ? { ...cubeNavigation(destination.turn), faceOn: seen.faceOn } : seen;
    if (sameNavigation(next, navigationRef.current)) return;
    navigationRef.current = next;
    setNavigation(next);
    // The edges unmount without a pointerleave or blur: one of them pointed at or focused is forgotten here, or its
    // caption would come back with the next face-on view.
    if (!next.faceOn) {
      setPointed(withoutEdge);
      setFocused(withoutEdge);
    }
  }, [flying]);

  useImperativeHandle(
    ref,
    () => ({
      turn(turn) {
        turnRef.current = turn;
        if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turn);
        // Turning away from where the last press was flying to: the user took the camera, the destination is void.
        const destination = destinationRef.current;
        if (destination) {
          const now = nearness(turn, destination.turn);
          if (now < destination.nearest - 1e-6) destinationRef.current = null;
          else destination.nearest = now;
        }
        navigate();
      },
    }),
    [navigate],
  );

  // A flight that never arrives (stopped by a press on the canvas) reports no more turns: when its time is over the
  // names go back to what is on screen.
  useEffect(() => () => clearTimeout(flightTimerRef.current), []);

  useEffect(() => {
    if (!shown) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Consumed: this Escape hides the caption only (it must not also leave the fullscreen fallback).
      event.preventDefault();
      setDismissed(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [shown]);

  const axisText = (preset: ViewPreset) => CUBE_FACES.find((face) => face.preset === preset)!.text;
  const faceName = (preset: ViewPreset) => t('controls.viewFrom', { axis: axisText(preset) });
  // Each key written out (not built from the direction): the i18n check finds the texts in use by their keys.
  const arrowName = (direction: CubeDirection) => {
    const axis = axisText(navigation[direction]);
    return {
      up: t('controls.neighbour.up', { axis }),
      left: t('controls.neighbour.left', { axis }),
      right: t('controls.neighbour.right', { axis }),
      down: t('controls.neighbour.down', { axis }),
    }[direction];
  };
  const edgeName = (direction: CubeDirection) => {
    const axis = axisText(navigation[direction]);
    return {
      up: t('controls.edge.up', { axis }),
      left: t('controls.edge.left', { axis }),
      right: t('controls.edge.right', { axis }),
      down: t('controls.edge.down', { axis }),
    }[direction];
  };

  /** Shows the caption of `control` while it is pointed at or holds the focus. */
  const captionOf = (control: CubeControl) => ({
    onFocus: () => {
      setFocused(control);
      setDismissed(false);
    },
    onBlur: () => setFocused((current) => (current === control ? null : current)),
    onPointerEnter: (event: ReactPointerEvent) => {
      clearTimeout(pointTimer.current);
      if (event.pointerType !== 'mouse' || event.buttons > 0) return;
      pointTimer.current = setTimeout(() => {
        setPointed(control);
        setDismissed(false);
      }, TIP_DELAY_MS);
    },
    onPointerLeave: () => {
      clearTimeout(pointTimer.current);
      setPointed((current) => (current === control ? null : current));
    },
    onPointerDown: () => {
      clearTimeout(pointTimer.current);
      setPointed(null);
    },
  });

  /** Flies to a view and remembers it as the destination for as long as the flight takes. */
  const view = (preset: ViewPreset, from?: ViewPreset) => {
    if (!actions) return;
    actions.view(preset, from);
    const turn = viewTurn(preset, from);
    destinationRef.current = {
      turn,
      until: performance.now() + FLIGHT_MS,
      nearest: nearness(turnRef.current, turn),
    };
    navigate();
    clearTimeout(flightTimerRef.current);
    flightTimerRef.current = setTimeout(navigate, FLIGHT_MS);
  };

  // Where a direction leads is read when pressed, from the same source as the names.
  const step = (direction: CubeDirection) => {
    const { front, [direction]: target } = cubeNavigation(flying()?.turn ?? turnRef.current);
    view(target, front);
  };

  const caption = (): string => {
    if (!shown) return '';
    const id = shown.slice(shown.indexOf(':') + 1);
    if (shown.startsWith('arrow:')) return arrowName(id as CubeDirection);
    if (shown.startsWith('edge:')) return edgeName(id as CubeDirection);
    const face = id as ViewPreset;
    return t('controls.shortcut', { label: faceName(face), key: SHORTCUT_LABELS[`view:${face}`] });
  };

  return (
    <div
      ref={rootRef}
      className={styles.viewCube}
      data-open={open}
      role="group"
      aria-label={t('controls.viewCube')}
      data-tip-anchor=""
      data-scene-overlay=""
    >
      <div className={styles.cubeBody} hidden={!open}>
        <div className={styles.cubeSpace}>
          <div ref={cubeRef} className={styles.cube} data-testid="view-cube">
            {CUBE_FACES.map((face) => (
              <button
                key={face.preset}
                type="button"
                className={styles.cubeFace}
                style={{ transform: faceTransform(face) }}
                data-axis={face.preset}
                aria-label={faceName(face.preset)}
                aria-keyshortcuts={ARIA_SHORTCUTS[`view:${face.preset}`]}
                onClick={() => view(face.preset)}
                {...captionOf(`face:${face.preset}`)}
              >
                {face.text}
              </button>
            ))}
          </div>
          {navigation.faceOn
            ? CUBE_DIRECTIONS.map((direction) => (
                <button
                  key={direction}
                  type="button"
                  className={styles.cubeEdge}
                  data-edge={direction}
                  tabIndex={-1}
                  aria-hidden="true"
                  aria-label={edgeName(direction)}
                  // A press leaves the focus where it is (the canvas keeps its keys).
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    if (document.activeElement === event.currentTarget) {
                      arrowsRef.current[direction]?.focus({ preventScroll: true });
                    }
                    step(direction);
                  }}
                  {...captionOf(`edge:${direction}`)}
                />
              ))
            : null}
        </div>
        {CUBE_DIRECTIONS.map((direction) => {
          const Glyph = ARROW_ICONS[direction];
          return (
            <button
              key={direction}
              ref={(element) => {
                arrowsRef.current[direction] = element;
              }}
              type="button"
              className={styles.cubeArrow}
              data-arrow={direction}
              aria-label={arrowName(direction)}
              onClick={() => step(direction)}
              {...captionOf(`arrow:${direction}`)}
            >
              <Glyph className={styles.cubeArrowIcon} strokeWidth={2} aria-hidden="true" focusable="false" />
            </button>
          );
        })}
      </div>
      <span className={styles.cubeCaption} data-tooltip="" aria-hidden="true" hidden={!shown}>
        {caption()}
      </span>
      <IconButton
        variant="quiet"
        className={styles.cubeToggle}
        label={open ? t('controls.cubeHide') : t('controls.cubeShow')}
        aria-expanded={open}
        dismissOnPress
        onPress={() => setOpen((value) => !value)}
      >
        {open ? <X aria-hidden="true" focusable="false" /> : <Box aria-hidden="true" focusable="false" />}
      </IconButton>
    </div>
  );
}
