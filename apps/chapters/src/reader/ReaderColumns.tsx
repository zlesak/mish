// The layout of a chapter's text and model (#613), the reader's and the student preview's: from 64rem text left and the
// scene right, narrower the scene on top and the text under it. The DOM order is the visual one (Tab, screen readers);
// the two are keyed, so a change of the layout moves them and the scene is not made again. Without a model, or without
// WebGL 2, one column, what stands for the model before the text. A model that cannot be had keeps its column, which
// says so: that is known only once the models answered, so the page stays put.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { hasNoWebGL2, looseSceneRule, revealUnderScene, useWideColumns } from '@mish/remote-kit/scene-layout';
import { useTranslation } from '@mish/i18n';
import { SidePanelEdge } from '@mish/remote-kit/side-panel';
import { Button } from '@mish/ui/button';
import { WIDE_QUERY } from './useFloatingNav';
import { keepPlace, takePlace, useCollapseMove, type CollapseMove, type Place } from './useCollapseMove';
import styles from './Reader.module.css';

export interface SceneSize {
  /** The text is hidden: the arrow from 64rem, "Zvětšit model" on a tablet. */
  enlarged: boolean;
  /** Where the text was read before it was hidden. */
  place: () => number;
  /** "Sbalit model": narrower than 64rem only. */
  collapsed: boolean;
  toggleEnlarged: () => void;
  /** `by`: the term that was chosen, which stays in sight. */
  setCollapsed: (collapsed: boolean, by?: Element) => void;
  /** #858: how the layout takes a change of `collapsed` (useCollapseMove); it calls `apply` to make it. */
  moveRef: RefObject<CollapseMove | null>;
}

/** Another step (`stepKey`) shows its text again; a collapsed model stays collapsed. */
export function useSceneSize(stepKey: unknown): SceneSize {
  const [enlargedOn, setEnlargedOn] = useState<{ step: unknown } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const enlarged = enlargedOn !== null && enlargedOn.step === stepKey;
  if (enlargedOn !== null && !enlarged) setEnlargedOn(null);
  // Where the reader was in the text, to go back there.
  const placeRef = useRef(0);
  const moveRef = useRef<CollapseMove | null>(null);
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
    moveRef,
    setCollapsed: (next, by) => {
      if (next === collapsed) return;
      const move = moveRef.current;
      if (move) move(next, () => setCollapsed(next), by);
      else setCollapsed(next);
    },
    place: () => placeRef.current,
    toggleEnlarged: () => {
      if (!enlarged) placeRef.current = window.scrollY;
      setEnlargedOn(enlarged ? null : { step: stepKey });
    },
  };
}

/** What a focused control keeps between itself and the floating bar. */
const BAR_GAP_PX = 16;

/** The bar floating at the bottom must not lie over what the keyboard just reached (WebKit leaves it there). */
function revealAboveBar(target: Element, columns: HTMLElement): void {
  const bar = columns.querySelector<HTMLElement>(`.${styles.nextPrev}[data-floating]`);
  if (!bar || bar.contains(target) || !target.matches(':focus-visible') || getComputedStyle(bar).position !== 'sticky')
    return;
  const model = columns.querySelector<HTMLElement>(`:scope > .${styles.model}`);
  const stuck = model && !window.matchMedia?.(WIDE_QUERY).matches && getComputedStyle(model).position === 'sticky';
  const covered = stuck ? model.getBoundingClientRect().bottom : 0;
  const box = target.getBoundingClientRect();
  const free = bar.getBoundingClientRect().top - BAR_GAP_PX;
  if (box.bottom > free && box.height <= free - covered)
    window.scrollBy({ top: box.bottom - free, behavior: 'instant' });
}

/** How long after a focus the floating bar coming up still counts as part of that step. */
const STEP_MS = 500;

/**
 * Keeps what the keyboard reaches above the floating bar. The browser scrolls to it a frame after the focus (WebKit),
 * and the bar may only start to float after that scroll, so both are waited for. Returns the focus handler.
 */
function useClearOfBar(rootRef: RefObject<HTMLDivElement | null>): (target: Element) => void {
  const stepRef = useRef<{ target: Element; at: number } | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => {
      const step = stepRef.current;
      if (step && step.target === document.activeElement && performance.now() - step.at < STEP_MS)
        revealAboveBar(step.target, root);
    });
    observer.observe(root, { subtree: true, attributeFilter: ['data-floating'] });
    return () => observer.disconnect();
  }, [rootRef]);
  return (target) => {
    stepRef.current = { target, at: performance.now() };
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (rootRef.current) revealAboveBar(target, rootRef.current);
      }),
    );
  };
}

/** A person taking the page over. */
const INPUTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * A panel of the viewer changes the height of the scene above the text. Near the end of the page WebKit's scroll
 * anchoring falls short of that, so the text ends up elsewhere: it is put back. Only where the browser moved the page
 * itself; where the panel is meant to push the text (the top of the page), the scroll stays. Not once the person has
 * scrolled or pressed something since.
 */
function holdText(text: HTMLElement): void {
  const top = text.getBoundingClientRect().top;
  const from = window.scrollY;
  const taken = new AbortController();
  for (const input of INPUTS)
    window.addEventListener(input, () => taken.abort(), { passive: true, signal: taken.signal });
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (taken.signal.aborted) return;
      taken.abort();
      const moved = text.getBoundingClientRect().top - top;
      if (window.scrollY !== from && Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
    }),
  );
}

/**
 * A button that only one layout has takes the keyboard with it: it goes to the model's name, and on a phone, where the
 * name is not shown, to "Sbalit model". `held` is the arrow or the button of the scene's bar that last had the keyboard.
 */
function useKeptKeyboard(barRef: RefObject<HTMLDivElement | null>, held: RefObject<Element | null>): void {
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const phone = window.matchMedia('(width < 40rem)');
    const wide = window.matchMedia(WIDE_QUERY);
    let frame = 0;
    const give = () => {
      const lost = held.current;
      const active = document.activeElement;
      if (!lost || (active && active !== document.body && active !== lost)) return;
      const bar = barRef.current;
      // On a phone the name of a shown model is read, not seen: the keyboard does not stay on it either.
      const unseen = phone.matches && lost.tagName === 'H2' && !bar?.closest('[data-collapsed]');
      if (lost.isConnected && lost.getClientRects().length && !unseen) return;
      const to = phone.matches ? bar?.querySelector<HTMLElement>(`.${styles.collapse}`) : bar?.querySelector('h2');
      to?.focus({ preventScroll: true });
    };
    // After the layout has changed with the window.
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(give);
    };
    phone.addEventListener('change', later);
    wide.addEventListener('change', later);
    return () => {
      cancelAnimationFrame(frame);
      phone.removeEventListener('change', later);
      wide.removeEventListener('change', later);
    };
  }, [barRef, held]);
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
  size: SceneSize;
}

export function ReaderColumns({ text, scene, notice = false, title, titleId, titleRef, size }: ReaderColumnsProps) {
  const { t } = useTranslation('chapters');
  const rootRef = useRef<HTMLDivElement>(null);
  const wide = useWideColumns(rootRef);
  const barRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const heldRef = useRef<Element | null>(null);
  useKeptKeyboard(barRef, heldRef);
  const clearOfBar = useClearOfBar(rootRef);
  const [plain] = useState(hasNoWebGL2);
  const columns = scene !== null && !plain;
  const collapsed = columns && !notice && size.collapsed;
  const handleRef = useRef<HTMLSpanElement>(null);
  const pressed = useCollapseMove({ textRef, barRef, handleRef, size });

  const probeRef = useRef<HTMLSpanElement>(null);
  const compactProbeRef = useRef<HTMLSpanElement>(null);
  // Whether the narrow scene sticks: looseSceneRule. Its height only keeps the text clear of it, and that of the bar at
  // the end of the text says where the stuck scene has to leave, so the bar never lies on it. Nothing is written in the
  // report of an observer (a "ResizeObserver loop").
  // #999: once the text has been scrolled under the stuck scene up to where the smaller scene ends, the scene gets that
  // small (`data-compact`). It keeps its place in the page (a margin under it), so no line of the text moves, and what
  // was behind its lower part comes into sight.
  const hasScene = scene !== null;
  useLayoutEffect(() => {
    const root = rootRef.current;
    const model = root?.querySelector<HTMLElement>(`:scope > .${styles.model}`);
    if (!root || !model) return undefined;
    const bar = root.querySelector<HTMLElement>(`.${styles.nextPrev}`);
    const isLoose = looseSceneRule();
    let frame = 0;
    /** The height of the scene at its whole size. */
    let full = 0;
    let loose = false;
    const compact = () => {
      const style = getComputedStyle(model);
      const small = compactProbeRef.current?.offsetHeight ?? 0;
      const can =
        !loose &&
        style.position === 'sticky' &&
        !window.matchMedia?.(WIDE_QUERY).matches &&
        root.matches(':not([data-plain], [data-collapsed], [data-enlarged], [data-notice])') &&
        small > 0 &&
        full > small;
      const scrolled = (parseFloat(style.top) || 0) - root.getBoundingClientRect().top;
      root.toggleAttribute('data-compact', can && scrolled >= full - small);
      // What is scrolled to lands under the smaller scene: everything in the text is far enough for it.
      root.style.setProperty('--reader-scene', `${loose ? 0 : can ? small : full}px`);
    };
    const measure = () => {
      loose = isLoose();
      root.toggleAttribute('data-loose', loose);
      root.removeAttribute('data-compact');
      full = model.getBoundingClientRect().height;
      root.style.setProperty('--reader-full', `${full}px`);
      if (bar?.parentElement) {
        const under = parseFloat(getComputedStyle(bar.parentElement).paddingBlockEnd) || 0;
        root.style.setProperty('--reader-end', `${bar.offsetHeight + under}px`);
      }
      compact();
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
    // A computer's scene stays as it is: a scroll reads nothing there.
    const scrolled = () => {
      if (!window.matchMedia?.(WIDE_QUERY).matches) compact();
    };
    window.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', scrolled);
    };
  }, [hasScene, collapsed, size.enlarged, notice]);

  // The enlarged scene is brought to the top of the window; the text comes back where it was read. Another step only
  // shows its text (its own move follows).
  // A window of another width wraps the text anew: the line is found again by its block, not by the number of pixels.
  // In a lower one the same number of pixels leaves the line below the window.
  const readRef = useRef<{ width: number; place: Place } | null>(null);
  const toggleEnlarged = () => {
    const text = textRef.current;
    if (!size.enlarged && text) readRef.current = { width: window.innerWidth, place: takePlace(text, null) };
    size.toggleEnlarged();
  };
  const shownRef = useRef({ enlarged: false, place: size.place });
  useLayoutEffect(() => {
    const before = shownRef.current.enlarged;
    shownRef.current = { enlarged: size.enlarged, place: size.place };
    if (size.enlarged === before) return;
    if (size.enlarged) rootRef.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    else {
      window.scrollTo({ top: size.place(), behavior: 'instant' });
      const read = readRef.current;
      const resized = read && (read.width !== window.innerWidth || read.place.height !== window.innerHeight);
      if (resized && read.place.target.getClientRects().length) keepPlace(read.place);
    }
  });

  const sceneColumn =
    scene === null ? null : (
      <section key="scene" className={styles.model} aria-labelledby={titleId}>
        <div
          ref={barRef}
          className={styles.sceneBar}
          onFocus={(event) => {
            heldRef.current = event.target;
          }}
          // A button still on screen was left by the person; one that is gone was not.
          onBlur={(event) => {
            if (event.target.getClientRects().length) heldRef.current = null;
          }}
        >
          <h2 id={titleId} ref={titleRef} tabIndex={-1} className={styles.modelTitle}>
            {title}
          </h2>
          {plain || notice ? null : (
            <>
              <Button variant="secondary" className={styles.enlarge} onPress={toggleEnlarged}>
                {size.enlarged ? t('reader.model.back') : t('reader.model.enlarge')}
              </Button>
              <Button
                variant="secondary"
                className={styles.collapse}
                aria-expanded={!size.collapsed}
                onPress={() => {
                  pressed();
                  size.setCollapsed(true);
                }}
              >
                {t('reader.model.collapse')}
              </Button>
            </>
          )}
        </div>
        <div
          className={styles.sceneBody}
          data-viewer-fill={plain || notice ? undefined : ''}
          data-viewer-notice={notice ? '' : undefined}
          // Before the viewer's own handler, while the panel is still as it was.
          onClickCapture={(event) => {
            const panel = (event.target as Element).closest('button[aria-expanded]');
            if (panel && textRef.current) holdText(textRef.current);
          }}
        >
          {scene}
        </div>
      </section>
    );

  // #858: a collapsed model leaves the page; this is the way back, from anywhere in the chapter.
  const handle = (
    <span
      key="handle"
      ref={handleRef}
      className={styles.handle}
      onFocus={(event) => {
        heldRef.current = event.target;
      }}
      onBlur={(event) => {
        if (event.target.getClientRects().length) heldRef.current = null;
      }}
    >
      <Button
        variant="secondary"
        aria-expanded={false}
        onPress={() => {
          pressed();
          size.setCollapsed(false);
        }}
      >
        {t('reader.model.expand')}
      </Button>
    </span>
  );

  // #995: the wide layout's edge between the text and the scene: the width of the text and its folding (#864). From it
  // the keyboard goes where it goes from a button of the scene's bar. A notice stands for no model: nothing to fold.
  const edge =
    columns && wide ? (
      <SidePanelEdge
        key="edge"
        folded={!notice && size.enlarged}
        onFold={notice ? undefined : toggleEnlarged}
        labels={{
          width: t('common:sidePanel.width'),
          value: (percent) => t('common:sidePanel.value', { percent }),
          fold: t('reader.chapterText.hide'),
          unfold: t('reader.chapterText.show'),
        }}
        onFocus={(event) => {
          heldRef.current = event.target;
        }}
        onBlur={(event) => {
          if (event.target.getClientRects().length) heldRef.current = null;
        }}
      />
    ) : null;

  const textColumn = (
    <div
      key="text"
      ref={textRef}
      className={styles.textColumn}
      data-page-column={columns ? undefined : ''}
      onFocus={(event: FocusEvent) => {
        const root = rootRef.current;
        // Under the stuck scene, or under the bar that brings a collapsed model back.
        if (!wide)
          revealUnderScene(
            event,
            root?.querySelector<HTMLElement>(collapsed ? `:scope > .${styles.handle}` : `:scope > .${styles.model}`),
          );
        clearOfBar(event.target);
      }}
    >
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
      data-collapsed={collapsed ? '' : undefined}
    >
      {/* One flat list, so no column mounts again when the scene comes or the layout changes. */}
      {[
        <span key="probe" ref={probeRef} className={styles.textProbe} aria-hidden="true" />,
        <span key="compactProbe" ref={compactProbeRef} className={styles.compactProbe} aria-hidden="true" />,
        ...(collapsed ? [handle] : []),
        ...(!columns ? [textColumn] : wide ? [textColumn, edge, sceneColumn] : [sceneColumn, textColumn]),
      ]}
    </div>
  );
}
