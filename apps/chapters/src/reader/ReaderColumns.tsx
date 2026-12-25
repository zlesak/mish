// The layout of a chapter's text and model (#613), the reader's and the student preview's: from 64rem text left and the
// scene right, narrower the scene on top and the text under it. The DOM order is the visual one (Tab, screen readers);
// the two are keyed, so a change of the layout moves them and the scene is not made again. Without a model, or without
// WebGL 2, one column, what stands for the model before the text. A model that cannot be had keeps its column, which
// says so: that is known only once the models answered, so the page stays put.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode, type Ref } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useWideLayout, WIDE_QUERY } from './useFloatingNav';
import styles from './Reader.module.css';

export interface SceneSize {
  /** "Zvětšit model": the text is hidden. */
  enlarged: boolean;
  /** Where the text was read before it was hidden. */
  place: () => number;
  /** "Sbalit model": narrower than 64rem only. */
  collapsed: boolean;
  toggleEnlarged: () => void;
  setCollapsed: (collapsed: boolean) => void;
}

/** As the viewer asks (@mish/3d-viewer `isWebGL2Available`, whose chunk is not here yet): known before the first draw. */
function hasNoWebGL2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !gl;
  } catch {
    return true;
  }
}

/** Another step (`stepKey`) shows its text again; a collapsed model stays collapsed. */
export function useSceneSize(stepKey: unknown): SceneSize {
  const [enlargedOn, setEnlargedOn] = useState<{ step: unknown } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const enlarged = enlargedOn !== null && enlargedOn.step === stepKey;
  if (enlargedOn !== null && !enlarged) setEnlargedOn(null);
  // Where the reader was in the text, to go back there.
  const placeRef = useRef(0);
  // A state the layout has no button to leave ends with the layout: nothing to enlarge on a phone, nothing to collapse
  // beside the text.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const phone = window.matchMedia('(width < 40rem)');
    const wide = window.matchMedia(WIDE_QUERY);
    const end = () => {
      if (phone.matches) setEnlargedOn(null);
      if (wide.matches) setCollapsed(false);
    };
    end();
    phone.addEventListener('change', end);
    wide.addEventListener('change', end);
    return () => {
      phone.removeEventListener('change', end);
      wide.removeEventListener('change', end);
    };
  }, []);
  return {
    enlarged,
    collapsed,
    setCollapsed,
    place: () => placeRef.current,
    toggleEnlarged: () => {
      if (!enlarged) placeRef.current = window.scrollY;
      setEnlargedOn(enlarged ? null : { step: stepKey });
    },
  };
}

export interface ReaderColumnsProps {
  /** The text column; `inline` is what stands for the model when there is one column (before the text itself). */
  text: (inline: ReactNode) => ReactNode;
  /** The model or what stands for it; `null` = the step has none. */
  scene: ReactNode;
  /** A notice stands for the model (not available): nothing to enlarge or collapse. */
  notice?: boolean;
  title: string;
  titleId: string;
  titleRef?: Ref<HTMLHeadingElement>;
  sceneRef?: Ref<HTMLElement>;
  size: SceneSize;
}

export function ReaderColumns({
  text,
  scene,
  notice = false,
  title,
  titleId,
  titleRef,
  sceneRef,
  size,
}: ReaderColumnsProps) {
  const { t } = useTranslation('chapters');
  const rootRef = useRef<HTMLDivElement>(null);
  // A change of the layout moves one of the two in the DOM, which drops the keyboard: it is given back.
  const heldRef = useRef<Element | null>(null);
  const wide = useWideLayout(() => {
    heldRef.current = rootRef.current?.contains(document.activeElement) ? document.activeElement : null;
  });
  useLayoutEffect(() => {
    const element = heldRef.current;
    heldRef.current = null;
    if (element instanceof HTMLElement && element.isConnected && document.activeElement !== element)
      element.focus({ preventScroll: true });
  });
  const [plain] = useState(hasNoWebGL2);
  const columns = scene !== null && !plain;

  // How tall the narrow scene is: the text scrolls clear of it, and one over about half the window is not stuck. With a
  // panel of the viewer opened the decision stays, so the scene does not leave the screen under the hand.
  const hasScene = scene !== null;
  useLayoutEffect(() => {
    const root = rootRef.current;
    const model = root?.querySelector<HTMLElement>(`:scope > .${styles.model}`);
    if (!root || !model || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      if (model.querySelector(`.${styles.sceneBody} button[aria-expanded='true']`)) return;
      const height = model.getBoundingClientRect().height;
      const loose = height > window.innerHeight * 0.55;
      root.toggleAttribute('data-loose', loose);
      root.style.setProperty('--reader-scene', `${loose ? 0 : height}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(model);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [hasScene]);

  // The enlarged scene is brought to the top of the window; the text comes back where it was read. Another step only
  // shows its text (its own move follows).
  const shownRef = useRef({ enlarged: false, place: size.place });
  useLayoutEffect(() => {
    const before = shownRef.current.enlarged;
    shownRef.current = { enlarged: size.enlarged, place: size.place };
    if (size.enlarged === before) return;
    if (size.enlarged) rootRef.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    else window.scrollTo({ top: size.place(), behavior: 'instant' });
  });

  // Under a scene stuck at the top, what gets the keyboard must not stay behind it.
  const revealUnderScene = (event: FocusEvent<HTMLDivElement>) => {
    const model = rootRef.current?.querySelector<HTMLElement>(`:scope > .${styles.model}`);
    if (wide || !model || getComputedStyle(model).position !== 'sticky') return;
    const covered = model.getBoundingClientRect().bottom;
    const box = event.target.getBoundingClientRect();
    if (box.top < covered && box.height < window.innerHeight - covered) event.target.scrollIntoView({ block: 'start' });
  };

  const sceneColumn =
    scene === null ? null : (
      <section key="scene" ref={sceneRef} className={styles.model} aria-labelledby={titleId}>
        <div className={styles.sceneBar}>
          <h2 id={titleId} ref={titleRef} tabIndex={-1} className={styles.modelTitle}>
            {title}
          </h2>
          {plain || notice ? null : (
            <>
              <Button variant="secondary" className={styles.enlarge} onPress={size.toggleEnlarged}>
                {size.enlarged ? t('reader.model.back') : t('reader.model.enlarge')}
              </Button>
              <Button
                variant="secondary"
                className={styles.collapse}
                aria-expanded={!size.collapsed}
                onPress={() => size.setCollapsed(!size.collapsed)}
              >
                {size.collapsed ? t('reader.model.expand') : t('reader.model.collapse')}
              </Button>
            </>
          )}
        </div>
        <div
          className={styles.sceneBody}
          data-viewer-fill={plain || notice ? undefined : ''}
          data-viewer-notice={notice ? '' : undefined}
        >
          {scene}
        </div>
      </section>
    );

  const textColumn = (
    <div key="text" className={styles.textColumn} onFocus={revealUnderScene}>
      {text(columns ? null : sceneColumn)}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={styles.columns}
      data-plain={columns ? undefined : ''}
      data-notice={columns && notice ? '' : undefined}
      data-enlarged={columns && !notice && size.enlarged ? '' : undefined}
      data-collapsed={columns && !notice && size.collapsed ? '' : undefined}
    >
      {!columns ? textColumn : wide ? [textColumn, sceneColumn] : [sceneColumn, textColumn]}
    </div>
  );
}
