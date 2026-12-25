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
