// "Předchozí / Další podkapitola" kept at the bottom of the screen while reading (#249). The bar is the reader's own
// navigation, always in its place under the subchapter (no second copy for screen readers); it only becomes sticky
// (CSS `[data-floating]`, no change of its box, so nothing moves: CLS) when the progress bar has scrolled out of view.
// It ends the text column, so it never covers the model; below 64rem the model may be stuck at the top (#613), and the
// progress bar is out of view once it is behind it. Sticky ends where its container ends: the bar never covers the end
// of the text.
import { useEffect, useState, type RefObject } from 'react';
import { useWideLayout, WIDE_QUERY } from '@mish/remote-kit/scene-layout';

export { useWideLayout, WIDE_QUERY };

/** Below it (30rem) the scene does not stick (Reader.module.css). */
const LOW_WINDOW = 480;

/**
 * Whether the bar must rest: in a low window below two columns it took the strip the text had under the scene, and
 * where it and the cookie bar would leave less than a third of the window to the page (large text on a small phone),
 * everything the keyboard reaches lay behind them.
 */
function useCrowded(navRef: RefObject<HTMLElement | null>, stepKey: string, wide: boolean): boolean {
  const [crowded, setCrowded] = useState(false);
  useEffect(() => {
    const measure = () => {
      const root = document.documentElement;
      const cookie = parseFloat(getComputedStyle(root).getPropertyValue('--mish-cookie-bar-height')) || 0;
      const taken = (navRef.current?.offsetHeight ?? 0) + cookie;
      const low = !wide && window.innerHeight < LOW_WINDOW;
      setCrowded(low || window.innerHeight - taken < window.innerHeight / 3);
    };
    measure();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (navRef.current) resize?.observe(navRef.current);
    // The shell's cookie bar says its height on <html>.
    const shell = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure);
    shell?.observe(document.documentElement, { attributeFilter: ['style'] });
    window.addEventListener('resize', measure);
    return () => {
      resize?.disconnect();
      shell?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [navRef, stepKey, wide]);
  return crowded;
}

/** As much as the header asks before it comes back (#655): less is a shake of the finger. */
const TURN_PX = 48;

/** Said by whoever moves the page to keep the reader's place: that is no scroll of theirs. */
export const PLACE_KEPT = 'mish-reader-place';

/**
 * #858: marks the floating bar `data-away` while the reader scrolls back up, until they go on down; never at the end of
 * the text, where it rests in its place. Whether that takes it out of sight is the stylesheet's decision (narrower than
 * two columns, not while it holds the keyboard). Another step starts with it shown.
 */
function useAwayScrollingUp(navRef: RefObject<HTMLElement | null>, stepKey: string): void {
  useEffect(() => {
    navRef.current?.removeAttribute('data-away');
    let last = window.scrollY;
    /** How far the page went one way since it last turned. */
    let run = 0;
    const kept = () => {
      last = window.scrollY;
      run = 0;
    };
    const onScroll = () => {
      const nav = navRef.current;
      if (!nav?.parentElement) return;
      // Past either end (a bounce) counts as the end: the way back from there is no scroll of the reader's.
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const y = Math.max(0, max > 0 ? Math.min(window.scrollY, max) : window.scrollY);
      const moved = y - last;
      last = y;
      if (!moved) return;
      run = moved > 0 === run > 0 ? run + moved : moved;
      const end = nav.parentElement.getBoundingClientRect().bottom;
      const under = parseFloat(getComputedStyle(nav.parentElement).paddingBlockEnd) || 0;
      const stuck = window.innerHeight - (parseFloat(getComputedStyle(nav).bottom) || 0);
      if (end - under <= stuck || run > TURN_PX) nav.removeAttribute('data-away');
      else if (run < -TURN_PX) nav.setAttribute('data-away', '');
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener(PLACE_KEPT, kept);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener(PLACE_KEPT, kept);
    };
  }, [navRef, stepKey]);
}

export function useFloatingNav(
  progressRef: RefObject<HTMLElement | null>,
  modelRef: RefObject<HTMLElement | null>,
  /** Changes when the step (and with it the model's box) changes. */
  stepKey: string,
  /** useWideLayout(): two columns. */
  wide: boolean,
  navRef: RefObject<HTMLElement | null>,
): boolean {
  const [progressVisible, setProgressVisible] = useState(true);
  const crowded = useCrowded(navRef, stepKey, wide);
  useAwayScrollingUp(navRef, stepKey);

  useEffect(() => {
    const progress = progressRef.current;
    if (typeof IntersectionObserver === 'undefined' || !progress) return undefined;
    const model = wide ? null : modelRef.current;
    let observer: IntersectionObserver | undefined;
    let covered = -1;
    // The strip of the screen behind a model stuck at the top; measured again when the model or the window changes, and
    // on a scroll (the header comes and goes above it).
    const watch = () => {
      const style = model && getComputedStyle(model);
      const next =
        model && style?.position === 'sticky'
          ? Math.round((parseFloat(style.top) || 0) + model.getBoundingClientRect().height)
          : 0;
      if (next === covered) return;
      covered = next;
      observer?.disconnect();
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) setProgressVisible(entry.isIntersecting);
        },
        { rootMargin: `${-covered}px 0px 0px 0px` },
      );
      observer.observe(progress);
    };
    watch();
    const resize = model && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(watch) : null;
    if (model) resize?.observe(model);
    window.addEventListener('resize', watch);
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(watch);
    };
    if (model) window.addEventListener('scroll', later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', later);
      observer?.disconnect();
      resize?.disconnect();
      window.removeEventListener('resize', watch);
    };
  }, [progressRef, modelRef, stepKey, wide]);

  return !progressVisible && !crowded;
}
