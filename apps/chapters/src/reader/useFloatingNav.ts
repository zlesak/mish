// "Předchozí / Další podkapitola" kept at the bottom of the screen while reading beside the model (#249). The bar is the
// reader's own navigation, always in its place under the subchapter (no second copy for screen readers); it only becomes
// sticky (CSS `[data-floating]`, no change of its box, so nothing moves: CLS) when the progress bar has scrolled out of
// view. It ends the text column, so it never covers the model. Below two columns (64rem) it stays at the end of the
// subchapter (#999): the window's height is the text's. Sticky ends where its container ends: the bar never covers the
// end of the text.
import { useEffect, useState, type RefObject } from 'react';
import { useWideLayout, WIDE_QUERY } from '@mish/remote-kit/scene-layout';

export { useWideLayout, WIDE_QUERY };

/**
 * Whether the bar must rest: where it and the cookie bar would leave less than a third of the window to the page (large
 * text), everything the keyboard reaches lay behind them.
 */
function useCrowded(navRef: RefObject<HTMLElement | null>, stepKey: string): boolean {
  const [crowded, setCrowded] = useState(false);
  useEffect(() => {
    const measure = () => {
      const root = document.documentElement;
      const cookie = parseFloat(getComputedStyle(root).getPropertyValue('--mish-cookie-bar-height')) || 0;
      const taken = (navRef.current?.offsetHeight ?? 0) + cookie;
      setCrowded(window.innerHeight - taken < window.innerHeight / 3);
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
  }, [navRef, stepKey]);
  return crowded;
}

export function useFloatingNav(
  progressRef: RefObject<HTMLElement | null>,
  /** Changes when the step changes. */
  stepKey: string,
  /** useWideLayout(): two columns. */
  wide: boolean,
  navRef: RefObject<HTMLElement | null>,
): boolean {
  const [progressVisible, setProgressVisible] = useState(true);
  const crowded = useCrowded(navRef, stepKey);

  useEffect(() => {
    const progress = progressRef.current;
    if (!wide || typeof IntersectionObserver === 'undefined' || !progress) return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setProgressVisible(entry.isIntersecting);
    });
    observer.observe(progress);
    return () => observer.disconnect();
  }, [progressRef, stepKey, wide]);

  return wide && !progressVisible && !crowded;
}
