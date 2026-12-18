// "Předchozí / Další podkapitola" kept at the bottom of the screen while reading (#249). The bar is the reader's own
// navigation, always in its place under the subchapter (no second copy for screen readers); it only becomes sticky
// (CSS `[data-floating]`, no change of its box, so nothing moves: CLS) when the progress bar has scrolled out of view.
// On a narrow screen the model is under the text: while the model is on screen the bar is not floating, so it never
// covers the model, and it sits under it at the end. On a wide screen the model is a column of its own (sticky), the bar
// floats under the text column only. Sticky ends where its container ends: the bar never covers the end of the text.
// #392: on a narrow screen the bar is rendered after the model (ChapterReader), so its DOM order (Tab, screen readers)
// is the visual one: text, model, bar; on a wide screen it ends the text column, before the model column.
import { useEffect, useRef, useState, type RefObject } from 'react';

/** The width from which text and model are two columns (Reader.module.css `@media (width >= 75rem)`). */
export const WIDE_QUERY = '(width >= 75rem)';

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
  const [modelVisible, setModelVisible] = useState(false);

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
