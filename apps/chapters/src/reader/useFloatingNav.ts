// "Předchozí / Další podkapitola" kept at the bottom of the screen while reading (#249). The bar is the reader's own
// navigation, always in its place under the subchapter (no second copy for screen readers); it only becomes sticky
// (CSS `[data-floating]`, no change of its box, so nothing moves: CLS) when the progress bar has scrolled out of view.
// On a narrow screen the model is under the text: while the model is on screen the bar is not floating, so it never
// covers the model, and it sits under it at the end. On a wide screen the model is a column of its own (sticky), the bar
// floats under the text column only. Sticky ends where its container ends: the bar never covers the end of the text.
import { useEffect, useState, type RefObject } from 'react';

/** The width from which text and model are two columns (Reader.module.css `@media (width >= 75rem)`). */
export const WIDE_QUERY = '(width >= 75rem)';

export function useFloatingNav(
  progressRef: RefObject<HTMLElement | null>,
  modelRef: RefObject<HTMLElement | null>,
  /** Changes when the step (and with it the model's box) changes. */
  stepKey: string,
): boolean {
  const [progressVisible, setProgressVisible] = useState(true);
  const [modelVisible, setModelVisible] = useState(false);
  const [wide, setWide] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const progress = progressRef.current;
    const model = modelRef.current;
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === progress) setProgressVisible(entry.isIntersecting);
        else if (entry.target === model) setModelVisible(entry.isIntersecting);
      }
    });
    if (progress) observer.observe(progress);
    if (model) observer.observe(model);
    else setModelVisible(false);
    return () => observer.disconnect();
  }, [progressRef, modelRef, stepKey]);

  return !progressVisible && (wide || !modelVisible);
}
