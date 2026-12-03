import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { useTranslation } from '@mish/i18n';
import { ARIA_SHORTCUTS, SHORTCUT_LABELS, type CameraActions, type ViewPreset } from '../scene/CameraActions';
import { CUBE_FACES, cubeTransform, faceTransform, type CameraTurn } from './cubeGeometry';
import styles from './ModelViewer.module.css';

export interface ViewCubeProps {
  /** Camera operations of the scene; `null` before init (the faces then do nothing). */
  actions: CameraActions | null;
  /**
   * The turning element: the viewer writes the camera's orientation into its `transform` on every turn (straight to
   * the DOM, no React render per frame).
   */
  cubeRef: RefObject<HTMLDivElement | null>;
  /** The last reported camera orientation, applied when the cube mounts. */
  turnRef: RefObject<CameraTurn>;
}

/**
 * The view cube (VUI, replaces the four preset view buttons of #268): the model's axes as a small cube in the top
 * right corner of the scene, turned with the camera. Each face is a real button named by its axis ("Pohled z +X"); a
 * press flies the camera to look from that side (the orbit flight of the preset views, a jump with reduced motion).
 *
 * Faces turned away are hidden (`backface-visibility`) and take no clicks; only the faces take pointer input, so a drag
 * next to the cube still turns the model. All six faces stay in the tab order (a fixed order, not one that changes
 * with the camera): a focused face may point away, so the cube shows its ring and a caption with the face's name and
 * key – the caption is visual only (`aria-hidden`), the name comes from `aria-label`, Escape hides it (WCAG 1.4.13).
 */
export function ViewCube({ actions, cubeRef, turnRef }: ViewCubeProps) {
  const { t } = useTranslation('viewer');
  const [pointed, setPointed] = useState<ViewPreset | null>(null);
  const [focused, setFocused] = useState<ViewPreset | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const shown = dismissed ? null : (focused ?? pointed);

  useLayoutEffect(() => {
    if (cubeRef.current) cubeRef.current.style.transform = cubeTransform(turnRef.current);
  }, [cubeRef, turnRef]);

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

  const name = (text: string) => t('controls.viewFrom', { axis: text });
  const shownFace = CUBE_FACES.find((face) => face.preset === shown);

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
              aria-label={name(face.text)}
              aria-keyshortcuts={ARIA_SHORTCUTS[`view:${face.preset}`]}
              onClick={() => actions?.view(face.preset)}
              onFocus={() => {
                setFocused(face.preset);
                setDismissed(false);
              }}
              onBlur={() => setFocused((current) => (current === face.preset ? null : current))}
              onPointerEnter={() => {
                setPointed(face.preset);
                setDismissed(false);
              }}
              onPointerLeave={() => setPointed((current) => (current === face.preset ? null : current))}
            >
              {face.text}
            </button>
          ))}
        </div>
      </div>
      <span className={styles.cubeCaption} data-tooltip="" aria-hidden="true" hidden={!shownFace}>
        {shownFace
          ? t('controls.shortcut', { label: name(shownFace.text), key: SHORTCUT_LABELS[`view:${shownFace.preset}`] })
          : ''}
      </span>
    </div>
  );
}
