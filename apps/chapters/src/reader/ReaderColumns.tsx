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

/** A change of height up to this is the browser's toolbar, not another window. */
const TOOLBAR_PX = 120;
/** A phone (below 40rem of the stylesheet) stacks the viewer's rows below the model, so it needs a taller window. */
const PHONE_PX = 640;
/** The least height of the window, in the size of the text, for the scene to stick. */
const PHONE_LINES = 37.5;
const OTHER_LINES = 30;

interface WindowSize {
  width: number;
  height: number;
  /** The root font size: the text as the reader has set it. */
  text: number;
}

const windowSize = (): WindowSize => ({
  width: window.innerWidth,
  height: window.innerHeight,
  text: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
});

const isAnotherWindow = (a: WindowSize, b: WindowSize) =>
  a.width !== b.width || a.text !== b.text || Math.abs(a.height - b.height) > TOOLBAR_PX;

const isTallEnoughToStick = ({ width, height, text }: WindowSize) =>
  height >= text * (width < PHONE_PX ? PHONE_LINES : OTHER_LINES);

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

  const probeRef = useRef<HTMLSpanElement>(null);
  // Whether the narrow scene sticks follows from the window and the text size alone, never from what the scene holds,
  // so it does not leave the screen under the reader's hand. Its height only keeps the text clear of it, and that of
  // the bar at the end of the text says where the stuck scene has to leave, so the bar never lies on it. Nothing is
  // written in the report of an observer (a "ResizeObserver loop").
  const hasScene = scene !== null;
  useLayoutEffect(() => {
    const root = rootRef.current;
    const model = root?.querySelector<HTMLElement>(`:scope > .${styles.model}`);
    if (!root || !model) return undefined;
    const bar = root.querySelector<HTMLElement>(`.${styles.nextPrev}`);
    let decided: WindowSize | undefined;
    let loose = false;
    let frame = 0;
    const measure = () => {
      const size = windowSize();
      if (!decided || isAnotherWindow(decided, size)) {
        decided = size;
        loose = !isTallEnoughToStick(size);
      }
      root.toggleAttribute('data-loose', loose);
      root.style.setProperty('--reader-scene', `${loose ? 0 : model.getBoundingClientRect().height}px`);
      if (bar?.parentElement) {
        const under = parseFloat(getComputedStyle(bar.parentElement).paddingBlockEnd) || 0;
        root.style.setProperty('--reader-end', `${bar.offsetHeight + under}px`);
      }
    };
    measure();
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    observer?.observe(model);
    if (bar) observer?.observe(bar);
    // A change of the text size does not always change the scene's height. A box of one root em says it, and nothing
    // else resizes it.
    if (probeRef.current) observer?.observe(probeRef.current);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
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
      {/* One flat list, so no column mounts again when the scene comes or the layout changes. */}
      {[
        <span key="probe" ref={probeRef} className={styles.textProbe} aria-hidden="true" />,
        ...(!columns ? [textColumn] : wide ? [textColumn, sceneColumn] : [sceneColumn, textColumn]),
      ]}
    </div>
  );
}
