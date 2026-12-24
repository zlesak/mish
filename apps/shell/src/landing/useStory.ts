/** The browser facts the interactive part of the landing page follows: its step, the layout and the motion setting. */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { NavigationType } from 'react-router';
import type { Scene } from './story';
import { watchWheelSteps } from './wheelSteps';

/** The same width as in the stylesheets of the story. */
export const WIDE = '(min-width: 64rem)';
const REDUCED = '(prefers-reduced-motion: reduce)';

function useMedia(query: string, fallback: boolean): boolean {
  return useSyncExternalStore(
    (change) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener('change', change);
      return () => list?.removeEventListener('change', change);
    },
    () => window.matchMedia?.(query).matches ?? fallback,
    () => fallback,
  );
}

/** A low narrow window (a phone in landscape, 400 % zoom): the stage does not stay, as in Interactive.module.css. */
const LOW = '(width < 64rem) and (height < 30rem)';

export const useWide = () => useMedia(WIDE, true);
export const useLow = () => useMedia(LOW, false);
const never = () => () => undefined;
/** False in the pre-rendered markup, where no button works yet. */
export const useHydrated = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
export const useReducedMotion = () => useMedia(REDUCED, false);

/** Where the reader was on each history entry that showed the interactive part, by the router's key of the entry. */
const positions = new Map<string, number>();
const entry = () => (window.history.state as { key?: string } | null)?.key ?? 'default';

/** Whether this document has shown the interactive part already: a later POP to it is Back or Forward. */
let shown = false;

/**
 * A real arrival: a link (PUSH, REPLACE), or the first load of the address. Not Back or Forward, not a reload: there the
 * browser puts the reader where they were, and the anchor of the address must not move them.
 */
function arrives(navigation: `${NavigationType}`): boolean {
  const first = !shown;
  shown = true;
  if (navigation !== 'POP') return true;
  const [opened] = (window.performance.getEntriesByType?.('navigation') ?? []) as PerformanceNavigationTiming[];
  return first && opened?.type !== 'reload' && opened?.type !== 'back_forward';
}

/**
 * The step on screen: the last section (`data-scene`) that starts above the middle of the window (lower on a narrow
 * screen, where the content is below the stage). Also: an arrival at an address with an anchor opens its section (the
 * app replaces the pre-rendered markup after the browser has scrolled).
 */
export function useStepScroll(rootRef: RefObject<HTMLElement | null>, navigation: `${NavigationType}` = 'PUSH'): Scene {
  const [scene, setScene] = useState<Scene>('intro');
  // How the page was reached counts once: a later navigation on the page is the router's to handle.
  const [reached] = useState(navigation);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const sections = [...root.querySelectorAll<HTMLElement>('[data-scene]')];
    const update = () => {
      const middle = window.innerHeight * (window.matchMedia?.(WIDE).matches === false ? 0.75 : 0.55);
      let current = sections[0];
      for (const section of sections) if (section.getBoundingClientRect().top < middle) current = section;
      if (current) setScene(current.dataset['scene'] as Scene);
    };
    const target = sections.find((section) => section.id && `#${section.id}` === window.location.hash);
    // Back to a step's address: Chromium goes to the anchor instead of restoring the position, because the page is
    // rendered only after the step through history. So the position is remembered here and put back a frame later.
    const left = positions.get(entry());
    const arrival = arrives(reached);
    if (arrival) target?.scrollIntoView?.({ behavior: 'instant' });
    const back =
      !arrival && left !== undefined
        ? requestAnimationFrame(() => window.scrollTo({ top: left, behavior: 'instant' }))
        : 0;
    const follow = () => {
      positions.set(entry(), window.scrollY);
      update();
    };
    update();
    // Links travel smoothly only from here on: a smooth scroll to the address's step, the browser's own or ours, ends
    // hundreds of pixels off on a slow machine, where the page still changes under it (snap.css).
    const travel = requestAnimationFrame(() => document.documentElement.setAttribute('data-travel', ''));
    window.addEventListener('scroll', follow, { passive: true });
    window.addEventListener('resize', update);
    const unwatch = watchWheelSteps(root);
    return () => {
      unwatch();
      cancelAnimationFrame(travel);
      cancelAnimationFrame(back);
      document.documentElement.removeAttribute('data-travel');
      window.removeEventListener('scroll', follow);
      window.removeEventListener('resize', update);
    };
  }, [rootRef, reached]);
  return scene;
}
