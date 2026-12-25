// "Předchozí / Další podkapitola" kept at the bottom of the screen while reading (#249). The bar is the reader's own
// navigation, always in its place under the subchapter (no second copy for screen readers); it only becomes sticky
// (CSS `[data-floating]`, no change of its box, so nothing moves: CLS) when the progress bar has scrolled out of view.
// It ends the text column, so it never covers the model; below 64rem the model may be stuck at the top (#613), and the
// progress bar is out of view once it is behind it. Sticky ends where its container ends: the bar never covers the end
// of the text.
import { useEffect, useRef, useState, type RefObject } from 'react';

/** The width from which text and model are two columns (Reader.module.css `@media (width >= 64rem)`). */
export const WIDE_QUERY = '(width >= 64rem)';

/**
 * Whether text and model are two columns now (WIDE_QUERY). Without matchMedia: one column (the order that reads right
 * on every width, #392).
 */
export function useWideLayout(
  /** Called when the layout is about to switch (only then), before the page re-renders (the old DOM is still there). */
  beforeSwitch?: () => void,
): boolean {
  const [wide, setWide] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches,
  );

  const beforeRef = useRef(beforeSwitch);
  useEffect(() => {
    beforeRef.current = beforeSwitch;
  });
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(WIDE_QUERY);
    let last = query.matches;
    const update = () => {
      // Only a real switch: a change event that leaves the layout as it was says nothing to the page.
      if (query.matches === last) return;
      last = query.matches;
      beforeRef.current?.();
      setWide(last);
    };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return wide;
}

export function useFloatingNav(
  progressRef: RefObject<HTMLElement | null>,
  modelRef: RefObject<HTMLElement | null>,
  /** Changes when the step (and with it the model's box) changes. */
  stepKey: string,
  /** useWideLayout(): two columns. */
  wide: boolean,
): boolean {
  const [progressVisible, setProgressVisible] = useState(true);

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

  return !progressVisible;
}
