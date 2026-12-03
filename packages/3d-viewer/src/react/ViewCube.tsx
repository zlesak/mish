import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { ARIA_SHORTCUTS, SHORTCUT_LABELS, type CameraActions, type ViewPreset } from '../scene/CameraActions';
import {
  CUBE_DIRECTIONS,
  CUBE_FACES,
  DEFAULT_CAMERA_TURN,
  cubeNavigation,
  cubeTransform,
  faceTransform,
  type CameraTurn,
  type CubeDirection,
  type CubeNavigation,
} from './cubeGeometry';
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
 * - the four edges of the face in front, as buttons while the view is face-on. They are pointer targets (out of the
 *   tab order: the arrows are the same commands, Tab would stop twice) and never take the focus on a press; an edge
 *   focused by other means hands the focus to its arrow, because it goes away as soon as the camera leaves the face.
 */
export function ViewCube({ actions, ref }: ViewCubeProps) {
  const { t } = useTranslation('viewer');
  const cubeRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef<CameraTurn>(DEFAULT_CAMERA_TURN);
  const arrowsRef = useRef<Partial<Record<CubeDirection, HTMLButtonElement | null>>>({});
  const [navigation, setNavigation] = useState(() => cubeNavigation(DEFAULT_CAMERA_TURN));
  const navigationRef = useRef(navigation);
  const [pointed, setPointed] = useState<CubeControl | null>(null);
  const [focused, setFocused] = useState<CubeControl | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // An edge that went away with its face-on view no longer has a caption.
  const present = (control: CubeControl | null) =>
    control?.startsWith('edge:') && !navigation.faceOn ? null : control;
  const shown = dismissed ? null : (present(focused) ?? present(pointed));

  useLayoutEffect(() => {
    if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turnRef.current);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      turn(turn) {
        turnRef.current = turn;
        if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turn);
        const next = cubeNavigation(turn);
        if (sameNavigation(next, navigationRef.current)) return;
        navigationRef.current = next;
        setNavigation(next);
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
    onPointerEnter: () => {
      setPointed(control);
      setDismissed(false);
    },
    onPointerLeave: () => setPointed((current) => (current === control ? null : current)),
  });

  // Where a direction leads is read when pressed, from the last turn the scene reported.
  const step = (direction: CubeDirection) => actions?.view(cubeNavigation(turnRef.current)[direction]);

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
      className={styles.viewCube}
      role="group"
      aria-label={t('controls.viewCube')}
      data-tip-anchor=""
      data-scene-overlay=""
    >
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
              onClick={() => actions?.view(face.preset)}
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
      <span className={styles.cubeCaption} data-tooltip="" aria-hidden="true" hidden={!shown}>
        {caption()}
      </span>
    </div>
  );
}
