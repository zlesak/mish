import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Axis3d, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X, type LucideIcon } from 'lucide-react';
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
  CUBE_VIEWS,
  DEFAULT_CAMERA_TURN,
  STEP_KEYS,
  cellTransform,
  cellsOf,
  composeLatin,
  cubeLabel,
  cubeNavigation,
  cubeTransform,
  currentView,
  faceTransform,
  stepView,
  termsOf,
  validOrientation,
  viewText,
  viewTurn,
  viewTurnAlong,
  type CameraTurn,
  type CubeCell,
  type CubeDirection,
  type CubeFace,
  type CubeNavigation,
  type CubeView,
  type LatinTerm,
  type ViewOrientation,
} from './cubeGeometry';
import { TIP_DELAY_MS } from './useHoverIntent';
import { IconButton, PadIcon } from './ViewerControls';
import styles from './ModelViewer.module.css';

/** What the viewer tells the cube. */
export interface ViewCubeHandle {
  /**
   * The camera turned: the cube follows. Its `transform` is written straight to the DOM (no React render per frame);
   * React renders only when the turn changes where the arrows lead (another face in front).
   */
  turn(turn: CameraTurn): void;
}

export interface ViewCubeProps {
  /** Camera operations of the scene; `null` before init (the faces, arrows and reset then do nothing). */
  actions: CameraActions | null;
  /**
   * The model's orientation (#290, #296): its front and up axis. With it the cube names the views by their Latin
   * directions (Anterior, Cranioanterior …) beside the axis; without it (or with the same axis twice) by axes only.
   */
  orientation?: ViewOrientation;
  ref?: Ref<ViewCubeHandle>;
}

/** The control of the cube the caption describes: a view (face, edge or corner) or an arrow. */
type CubeControl = `view:${string}` | `arrow:${CubeDirection}`;

/** Where each view's real button sits (its canonical face and cell), and the pointer-only copies on the other faces. */
interface Placement {
  face: CubeFace;
  cell: CubeCell;
}
const BUTTON_CELLS = new Map<string, Placement>();
const COPY_CELLS: Placement[] = [];
for (const face of CUBE_FACES) {
  for (const cell of cellsOf(face)) {
    if (cell.canonical) BUTTON_CELLS.set(cell.view, { face, cell });
    else COPY_CELLS.push({ face, cell });
  }
}
const FACE_OF = new Map(CUBE_FACES.map((face) => [face.preset as string, face]));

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

const sameNavigation = (a: CubeNavigation, b: CubeNavigation) =>
  a.front === b.front && a.right === b.right && a.up === b.up;

/**
 * Whether the stage is narrow, as the stylesheet's container query says (#287: `--cube-default: closed` below 40rem of
 * the stage's width) – one breakpoint, kept in the CSS. Without layout (or the query) the cube is open.
 */
const startsClosed = (root: HTMLElement) =>
  getComputedStyle(root).getPropertyValue('--cube-default').trim() === 'closed';

/** Writes which face shows its label and the label's turn (#287) straight to the faces, like the cube's transform. */
function writeLabels(faces: Partial<Record<ViewPreset, HTMLElement | null>>, turn: CameraTurn) {
  const label = cubeLabel(turn);
  for (const { preset } of CUBE_FACES) {
    const face = faces[preset];
    if (!face) continue;
    if (label?.preset === preset) {
      face.setAttribute('data-facing', '');
      face.style.setProperty('--label-turn', `${label.degrees}deg`);
    } else {
      face.removeAttribute('data-facing');
      face.style.removeProperty('--label-turn');
    }
  }
}

/** Marks the view the camera looks from on every part of the cube that presses it (and `aria-current` on its button). */
function writeCurrent(cube: HTMLElement | null, id: string | null, last: { current: string | null }) {
  if (!cube || last.current === id) return;
  last.current = id;
  for (const element of cube.querySelectorAll<HTMLElement>('[data-view]')) {
    if (element.dataset['view'] === id) {
      element.setAttribute('data-current', '');
      if (element.tagName === 'BUTTON') element.setAttribute('aria-current', 'true');
    } else {
      element.removeAttribute('data-current');
      element.removeAttribute('aria-current');
    }
  }
}

/**
 * The view cube (VUI, replaces the four preset view buttons of #268): the model's axes as a small cube in the top
 * right corner of the scene, turned with the camera. Each face is a real button named by its axis ("Pohled z +X"); a
 * press flies the camera to look from that side (the orbit flight of the preset views, a jump with reduced motion).
 *
 * Faces turned away are hidden (`backface-visibility`) and take no clicks; only the buttons take pointer input, so a
 * drag next to the cube still turns the model. All six faces stay in the tab order (a fixed order, not one that changes
 * with the camera): a focused face may point away, so the cube shows its ring and a caption with the face's name and
 * key – the caption is visual only (`aria-hidden`), the name comes from `aria-label`, Escape hides it (WCAG 1.4.13).
 * #287: only the face that looks at the camera shows its label, turned level (`cubeLabel`) – never a squashed text.
 *
 * #280, #287: looking straight at a face, no other face can be pressed – they are behind it. Four arrows on the edges
 * of the cube's box lead to the neighbours, named by the view they go to ("Vlevo: pohled z −X"). They are always in
 * the tab order and show while the pointer is over the cube or the focus is in it (CSS); for touch (`pointer: coarse`)
 * they stay hidden and let taps through – a drag turns the model there. From an oblique view they step from the nearest
 * face (`cubeNavigation`), so a press always changes the view.
 *
 * A step says which face it comes from (`view(preset, from)`): over the top or the bottom the camera arrives with
 * that face on the side it left by, so "up" then "down" comes back and "up" twice reaches the face behind. Pressed
 * while a flight is on its way, a step starts from the flight's destination: two quick presses are two steps.
 *
 * #287: "Výchozí pohled" (the camera panel's reset, key R) sits in a corner of the cube's box, the toggle in the other.
 * Folded, the cube is one orientation icon. A stage narrower than 40rem (the stylesheet's container query) starts
 * folded; until the user folds or opens it, the default follows the stage's width, then the choice stays.
 */
export function ViewCube({ actions, orientation, ref }: ViewCubeProps) {
  const { t } = useTranslation('viewer');
  const cubeRef = useRef<HTMLDivElement>(null);
  const facesRef = useRef<Partial<Record<ViewPreset, HTMLButtonElement | null>>>({});
  const buttonsRef = useRef<Record<string, HTMLButtonElement | null>>({});
  const currentRef = useRef<{ current: string | null }>({ current: null });
  // Roving focus (#290): one of the 26 buttons is in the tab order, the arrow keys move it.
  const [roving, setRoving] = useState('+z');
  // The view whose parts light up together: the pointed-at one, else the focused one.
  const [pointerHot, setPointerHot] = useState<string | null>(null);
  const [focusHot, setFocusHot] = useState<string | null>(null);
  const hot = pointerHot ?? focusHot;
  const termsOn = validOrientation(orientation) ? orientation : undefined;
  const turnRef = useRef<CameraTurn>(DEFAULT_CAMERA_TURN);
  const [navigation, setNavigation] = useState(() => cubeNavigation(DEFAULT_CAMERA_TURN));
  const navigationRef = useRef(navigation);
  const destinationRef = useRef<Destination | null>(null);
  const flightTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [pointed, setPointed] = useState<CubeControl | null>(null);
  const [focused, setFocused] = useState<CubeControl | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // Collapsible like the camera panel: closed, only the orientation icon is left and the model is free. `chosen` is the
  // user's own choice; before one, the stage's width decides (`narrow`).
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [narrow, setNarrow] = useState(false);
  const open = chosen ?? !narrow;
  const rootRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef<HTMLDivElement>(null);
  const pointTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = dismissed ? null : (focused ?? pointed);

  // The stage's width, read again whenever the stage changes size (the first time before the first paint).
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const measure = () => setNarrow(startsClosed(root));
    measure();
    const stage = root.parentElement;
    if (!stage || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // On mount and whenever the cube comes back from collapsed: it shows the camera's current turn.
  useLayoutEffect(() => {
    if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turnRef.current);
    writeLabels(facesRef.current, turnRef.current);
    currentRef.current.current = null;
    writeCurrent(cubeRef.current, currentView(turnRef.current), currentRef.current);
  }, [open]);

  useEffect(() => () => clearTimeout(pointTimerRef.current), []);

  // #300: the arrows show while a mouse is over the cube's box (`data-near`, read by the stylesheet next to :hover). The
  // box is flat and read from the pointer's position, not from what the pointer hits: WebKit's hit test leaves the CSS
  // 3D parts of the cube out for a second or two after the scene was repainted under hidden overlays, and then
  // reports the hover on the canvas until the next mouse move. Not while a button is held (a drag turns the model).
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !open) return undefined;
    const set = (near: boolean) => root.toggleAttribute('data-near', near);
    const onMove = (event: PointerEvent) => {
      const space = spaceRef.current;
      if (!space || event.pointerType !== 'mouse' || event.buttons > 0) {
        set(false);
        return;
      }
      const box = space.getBoundingClientRect();
      set(
        event.clientX >= box.left &&
          event.clientX <= box.right &&
          event.clientY >= box.top &&
          event.clientY <= box.bottom,
      );
    };
    const off = () => set(false);
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerleave', off);
    window.addEventListener('blur', off);
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', off);
      window.removeEventListener('blur', off);
      set(false);
    };
  }, [open]);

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
   * Where the arrows lead now – the one source of their names and of a press: the neighbours of a flight's destination
   * while it is on its way (a second quick press means "once more", and the name says so), else of the view on screen.
   * Renders only when something changed.
   */
  const navigate = useCallback(() => {
    const destination = flying();
    const next = cubeNavigation(destination ? destination.turn : turnRef.current);
    if (sameNavigation(next, navigationRef.current)) return;
    navigationRef.current = next;
    setNavigation(next);
  }, [flying]);

  useImperativeHandle(
    ref,
    () => ({
      turn(turn) {
        turnRef.current = turn;
        if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turn);
        writeLabels(facesRef.current, turn);
        writeCurrent(cubeRef.current, currentView(turn), currentRef.current);
        // The parts move under a resting pointer, which may not report the change: its highlight is void.
        setPointerHot(null);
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

  // Each key written out (not built from the term): the i18n check finds the texts in use by their keys.
  const words: Record<LatinTerm, { name: string; stem: string; abbr: string }> = {
    anterior: {
      name: t('cube.term.anterior.name'),
      stem: t('cube.term.anterior.stem'),
      abbr: t('cube.term.anterior.abbr'),
    },
    posterior: {
      name: t('cube.term.posterior.name'),
      stem: t('cube.term.posterior.stem'),
      abbr: t('cube.term.posterior.abbr'),
    },
    sinister: {
      name: t('cube.term.sinister.name'),
      stem: t('cube.term.sinister.stem'),
      abbr: t('cube.term.sinister.abbr'),
    },
    dexter: { name: t('cube.term.dexter.name'), stem: t('cube.term.dexter.stem'), abbr: t('cube.term.dexter.abbr') },
    cranialis: {
      name: t('cube.term.cranialis.name'),
      stem: t('cube.term.cranialis.stem'),
      abbr: t('cube.term.cranialis.abbr'),
    },
    caudalis: {
      name: t('cube.term.caudalis.name'),
      stem: t('cube.term.caudalis.stem'),
      abbr: t('cube.term.caudalis.abbr'),
    },
  };
  /** The Latin name of a view ("Cranioanterior"), only with an orientation. */
  const latinName = (view: CubeView) =>
    termsOn
      ? composeLatin(termsOf(view.vector, termsOn), (term, form) => words[term][form === 'stem' ? 'stem' : 'name'])
      : null;
  /** What names a view: the axes, with an orientation the Latin direction and then the axes ("Anterior (+Z)"). */
  const viewLabel = (view: CubeView) => {
    const axis = viewText(view.vector);
    const latin = latinName(view);
    return latin ? `${latin} (${axis})` : axis;
  };
  const viewName = (view: CubeView) => {
    const latin = latinName(view);
    const axis = viewText(view.vector);
    if (!latin) return t('controls.viewFrom', { axis });
    // A face shows its abbreviation as text; the name has it as a word of its own (WCAG 2.5.3, label in name).
    const [first] = termsOn ? termsOf(view.vector, termsOn) : [];
    return view.kind === 'face' && first
      ? t('controls.viewNamedLabel', { name: latin, label: words[first].abbr, axis })
      : t('controls.viewNamed', { name: latin, axis });
  };
  const viewById = (id: string) => CUBE_VIEWS.find((view) => view.id === id)!;
  /** The text on a face: its axis, with an orientation the abbreviation of its Latin direction. */
  const faceText = (face: CubeFace) =>
    termsOn ? words[termsOf(viewById(face.preset).vector, termsOn)[0]!].abbr : face.text;
  const faceName = (preset: ViewPreset) => viewName(viewById(preset));
  // Each key written out (not built from the direction): the i18n check finds the texts in use by their keys.
  const arrowName = (direction: CubeDirection) => {
    const axis = viewLabel(viewById(navigation[direction]));
    return {
      up: t('controls.neighbour.up', { axis }),
      left: t('controls.neighbour.left', { axis }),
      right: t('controls.neighbour.right', { axis }),
      down: t('controls.neighbour.down', { axis }),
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
      clearTimeout(pointTimerRef.current);
      if (event.pointerType !== 'mouse' || event.buttons > 0) return;
      pointTimerRef.current = setTimeout(() => {
        setPointed(control);
        setDismissed(false);
      }, TIP_DELAY_MS);
    },
    onPointerLeave: () => {
      clearTimeout(pointTimerRef.current);
      setPointed((current) => (current === control ? null : current));
    },
    onPointerDown: () => {
      clearTimeout(pointTimerRef.current);
      setPointed(null);
    },
  });

  /** Remembers where the camera is flying to, for as long as the flight takes. */
  const flyTo = (turn: CameraTurn) => {
    destinationRef.current = {
      turn,
      until: performance.now() + FLIGHT_MS,
      nearest: nearness(turnRef.current, turn),
    };
    navigate();
    clearTimeout(flightTimerRef.current);
    flightTimerRef.current = setTimeout(navigate, FLIGHT_MS);
  };

  /** Flies to a view and remembers it as the destination. */
  const view = (preset: ViewPreset, from?: ViewPreset) => {
    if (!actions) return;
    actions.view(preset, from);
    flyTo(viewTurn(preset, from));
  };

  /** A press on a face, an edge or a corner (#290): the camera flies to look from there. */
  const viewOf = (target: CubeView) => {
    if (target.kind === 'face') return view(target.id as ViewPreset);
    if (!actions) return;
    actions.view(target.vector);
    flyTo(viewTurnAlong(target.vector));
  };

  /** "Výchozí pohled": the camera panel's reset; the arrows then step from the default view it flies to. */
  const reset = () => {
    if (!actions) return;
    actions.reset();
    flyTo(DEFAULT_CAMERA_TURN);
  };

  // Where a direction leads is read when pressed, from the same source as the names.
  const step = (direction: CubeDirection) => {
    const { front, [direction]: target } = cubeNavigation(flying()?.turn ?? turnRef.current);
    view(target, front);
  };

  /** Class, place and size of an edge or corner area on its face. */
  const cellLook = ({ face, cell }: Placement, target: CubeView) => ({
    className: styles.cubeCell,
    'data-kind': target.kind,
    style: {
      transform: cellTransform(face, cell),
      inlineSize: cell.column === 0 ? 'calc(var(--cube-face) - 2 * var(--cube-edge))' : 'var(--cube-edge)',
      blockSize: cell.row === 0 ? 'calc(var(--cube-face) - 2 * var(--cube-edge))' : 'var(--cube-edge)',
    },
  });

  const caption = (): string => {
    if (!shown) return '';
    const id = shown.slice(shown.indexOf(':') + 1);
    if (shown.startsWith('arrow:')) return arrowName(id as CubeDirection);
    const target = viewById(id);
    const key = target.kind === 'face' ? SHORTCUT_LABELS[`view:${id as ViewPreset}`] : null;
    // Edges and corners have no key of their own: the name alone.
    return key ? t('controls.shortcut', { label: faceName(id as ViewPreset), key }) : viewName(target);
  };

  // Roving focus (#290): the arrow keys and PageUp/PageDown move between the 26 views, along the model's axes.
  const onCubeKeyDown = (event: ReactKeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !STEP_KEYS.includes(event.key)) return;
    const id = (event.target as HTMLElement).closest('[data-view]')?.getAttribute('data-view');
    if (!id) return;
    // Consumed even at the border: it must not turn the model through the stage's own arrow keys.
    event.preventDefault();
    const next = stepView(id, event.key);
    if (next) buttonsRef.current[next]?.focus();
  };

  /** Everything the parts of one view share: name, press, caption and the common highlight. */
  const partProps = (target: CubeView) => ({
    'data-view': target.id,
    'data-hot': hot === target.id ? '' : undefined,
    onClick: () => viewOf(target),
    ...captionOf(`view:${target.id}`),
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType === 'mouse') setPointerHot(target.id);
      captionOf(`view:${target.id}`).onPointerEnter(event);
    },
    onPointerLeave: () => {
      setPointerHot((current) => (current === target.id ? null : current));
      captionOf(`view:${target.id}`).onPointerLeave();
    },
  });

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
      {/* First, so it is the group's first tooltip; positioned below the box (CSS). */}
      <span className={styles.cubeCaption} data-tooltip="" aria-hidden="true" hidden={!shown}>
        {caption()}
      </span>
      <div ref={spaceRef} className={styles.cubeSpace} hidden={!open}>
        <div ref={cubeRef} className={styles.cube} data-testid="view-cube" onKeyDown={onCubeKeyDown}>
          {CUBE_VIEWS.map((target) => {
            const face = FACE_OF.get(target.id);
            const placement = BUTTON_CELLS.get(target.id);
            const part = partProps(target);
            const common = {
              'aria-label': viewName(target),
              tabIndex: roving === target.id ? 0 : -1,
              ref: (element: HTMLButtonElement | null) => {
                buttonsRef.current[target.id] = element;
                if (face) facesRef.current[face.preset] = element;
              },
              ...part,
              onFocus: () => {
                setRoving(target.id);
                setFocusHot(target.id);
                part.onFocus();
              },
              onBlur: () => {
                setFocusHot((current) => (current === target.id ? null : current));
                part.onBlur();
              },
            };
            if (face) {
              return (
                <button
                  key={target.id}
                  type="button"
                  {...common}
                  className={styles.cubeFace}
                  style={{ transform: faceTransform(face) }}
                  data-axis={face.preset}
                  aria-keyshortcuts={ARIA_SHORTCUTS[`view:${face.preset}`]}
                >
                  <span className={styles.cubeLabel}>{faceText(face)}</span>
                </button>
              );
            }
            return <button key={target.id} type="button" {...common} {...cellLook(placement!, target)} />;
          })}
          {/* The same edges and corners on the other faces they touch: the pointer finds them from any side. */}
          {COPY_CELLS.map(({ face, cell }) => (
            <span
              key={`${face.preset}:${cell.view}`}
              aria-hidden="true"
              {...partProps(viewById(cell.view))}
              {...cellLook({ face, cell }, viewById(cell.view))}
            />
          ))}
        </div>
        {CUBE_DIRECTIONS.map((direction) => {
          const Glyph = ARROW_ICONS[direction];
          return (
            <button
              key={direction}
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
        <span className={styles.cubeCorner} data-corner="start">
          <IconButton
            variant="quiet"
            className={styles.cubeTool}
            label={t('controls.reset')}
            shortcut="reset"
            onPress={reset}
          >
            <PadIcon name="reset" />
          </IconButton>
        </span>
      </div>
      <span className={styles.cubeCorner} data-corner="end">
        <IconButton
          variant="quiet"
          className={`${styles.cubeTool} ${styles.cubeToggle}`}
          label={open ? t('controls.cubeHide') : t('controls.cubeShow')}
          aria-expanded={open}
          dismissOnPress
          onPress={() => setChosen(!open)}
        >
          {open ? (
            <X className={styles.padIcon} aria-hidden="true" focusable="false" />
          ) : (
            <Axis3d className={styles.padIcon} aria-hidden="true" focusable="false" />
          )}
        </IconButton>
      </span>
    </div>
  );
}
