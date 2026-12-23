import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Axis3d, X } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { ARIA_SHORTCUTS, SHORTCUT_LABELS, type CameraActions, type ViewPreset } from '../scene/CameraActions';
import {
  CUBE_FACES,
  CUBE_TURN,
  CUBE_VIEWS,
  DEFAULT_CAMERA_TURN,
  STEP_KEYS,
  cellTransform,
  awayFaces,
  cellsOf,
  composeLatin,
  cubeLabel,
  cubeTransform,
  currentView,
  faceTransform,
  stepView,
  termsOf,
  turned,
  validOrientation,
  viewText,
  type CameraTurn,
  type CubeCell,
  type CubeFace,
  type CubeView,
  type LatinTerm,
  type ViewOrientation,
} from './cubeGeometry';
import { TIP_DELAY_MS } from './useHoverIntent';
import { IconButton, PadIcon } from './ViewerControls';
import styles from './ModelViewer.module.css';

/** What the viewer tells the cube. */
export interface ViewCubeHandle {
  /** The camera turned: the cube follows. Its turn is written straight to the DOM (no React render per frame). */
  turn(turn: CameraTurn): void;
}

export interface ViewCubeProps {
  /** Camera operations of the scene; `null` before init (the faces and reset then do nothing). */
  actions: CameraActions | null;
  /**
   * The model's orientation (#290, #296): its front and up axis. With it the cube names the views by their Latin
   * directions (Anterior, Cranioanterior …) beside the axis; without it (or with the same axis twice) by axes only.
   */
  orientation?: ViewOrientation;
  ref?: Ref<ViewCubeHandle>;
  /** No model to turn (#614): hidden, out of the tab order. */
  inert?: boolean;
}

/** The control of the cube the caption describes: a view (face, edge or corner). */
type CubeControl = `view:${string}`;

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

/**
 * Writes the cube's turn to its element: the turn every part carries in its transform (`turned`, #305) and which faces
 * are turned away (`data-away`, hidden by the stylesheet and out of the pointer's reach, still in the tab order).
 */
function writeTurn(cube: HTMLElement | null, turn: CameraTurn) {
  if (!cube) return;
  cube.style.setProperty(CUBE_TURN, cubeTransform(turn));
  cube.setAttribute('data-away', awayFaces(turn).join(' '));
}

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
 * Faces turned away are hidden (`data-away`, #305: not `backface-visibility`) and take no clicks; only the buttons take pointer input, so a
 * drag next to the cube still turns the model. All six faces stay in the tab order (a fixed order, not one that changes
 * with the camera): a focused face may point away, so the cube shows its ring and a caption with the face's name and
 * key – the caption is visual only (`aria-hidden`), the name comes from `aria-label`, Escape hides it (WCAG 1.4.13).
 * #287: only the face that looks at the camera shows its label, turned level (`cubeLabel`) – never a squashed text.
 *
 * #302: no arrows around the cube – a face, an edge or a corner is the way to every view (the faces behind the one in
 * front are reached through its edges and corners, or by the roving focus with the arrow keys, #290).
 *
 * #287: "Výchozí pohled" (the camera panel's reset, key R) sits in a corner of the cube's box, the toggle in the other.
 * Folded, the cube is one orientation icon. #302: it starts folded at every stage width; once the user opens or folds
 * it, the choice stays (for the visit of the page).
 */
export function ViewCube({ actions, orientation, inert, ref }: ViewCubeProps) {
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
  const [pointed, setPointed] = useState<CubeControl | null>(null);
  const [focused, setFocused] = useState<CubeControl | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // Collapsible like the camera panel: closed (the default, #302), only the orientation icon is left and the model is
  // free.
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const pointTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = dismissed ? null : (focused ?? pointed);

  // On mount and whenever the cube comes back from collapsed: it shows the camera's current turn.
  useLayoutEffect(() => {
    writeTurn(cubeRef.current, turnRef.current);
    writeLabels(facesRef.current, turnRef.current);
    currentRef.current.current = null;
    writeCurrent(cubeRef.current, currentView(turnRef.current), currentRef.current);
  }, [open]);

  useEffect(() => () => clearTimeout(pointTimerRef.current), []);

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

  useImperativeHandle(
    ref,
    () => ({
      turn(turn) {
        turnRef.current = turn;
        writeTurn(cubeRef.current, turn);
        writeLabels(facesRef.current, turn);
        writeCurrent(cubeRef.current, currentView(turn), currentRef.current);
        // The parts move under a resting pointer, which may not report the change: its highlight is void.
        setPointerHot(null);
      },
    }),
    [],
  );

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

  /** A press on a face, an edge or a corner (#290): the camera flies to look from there. */
  const viewOf = (target: CubeView) => {
    if (!actions) return;
    actions.view(target.kind === 'face' ? (target.id as ViewPreset) : target.vector);
  };

  /** "Výchozí pohled": the camera panel's reset. */
  const reset = () => actions?.reset();

  /** Class, place and size of an edge or corner area on its face. */
  const cellLook = ({ face, cell }: Placement, target: CubeView) => ({
    className: styles.cubeCell,
    'data-kind': target.kind,
    'data-on': face.preset,
    style: {
      transform: turned(cellTransform(face, cell)),
      inlineSize: cell.column === 0 ? 'calc(var(--cube-face) - 2 * var(--cube-edge))' : 'var(--cube-edge)',
      blockSize: cell.row === 0 ? 'calc(var(--cube-face) - 2 * var(--cube-edge))' : 'var(--cube-edge)',
    },
  });

  const caption = (): string => {
    if (!shown) return '';
    const id = shown.slice(shown.indexOf(':') + 1);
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
      inert={inert}
      data-open={open}
      role="group"
      aria-label={t('controls.viewCube')}
      data-tip-anchor=""
      data-scene-overlay=""
      data-callout-obstacle=""
    >
      {/* First, so it is the group's first tooltip; positioned below the box (CSS). */}
      <span className={styles.cubeCaption} data-tooltip="" aria-hidden="true" hidden={!shown}>
        {caption()}
      </span>
      <div className={styles.cubeSpace} hidden={!open}>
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
                  style={{ transform: turned(faceTransform(face)) }}
                  data-on={face.preset}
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
          onPress={() => setOpen(!open)}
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
