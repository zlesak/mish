/** The browser facts the interactive part of the landing page follows: its step, the layout and the motion setting. */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { NavigationType } from 'react-router';
import type { Scene } from './story';
import { watchSnapHold } from './snapHold';
import { watchWheelSteps } from './wheelSteps';

/** The same width as in the stylesheets of the story. */
export const WIDE = '(min-width: 48rem)';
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

/**
 * A narrow window too low for a stage that stays beside any text (a phone in landscape with large text, 400 % zoom): as
 * in Interactive.module.css. A page enlarged to 200 % on a notebook still has the room, and so has its sample.
 */
const LOW = '(width < 48rem) and (height < 24rem)';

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

/** Where the reader was on each history entry that showed the interactive part, by the key of the entry. */
const positions = new Map<string, number>();

/**
 * The key of the entry on screen. The router gives none to the first entry of a visit, and a plain link to an anchor
 * (the call to try, the skip link, the way up) makes an entry without one: such an entry gets its own here, beside what
 * it holds already (`idx`, by which the router and the leave guard count).
 */
function entry(): string {
  const state = window.history.state as { key?: string } | null;
  if (state?.key) return state.key;
  const key = Math.random().toString(36).slice(2, 10);
  window.history.replaceState({ ...state, key }, '');
  return key;
}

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

/** A turn of the device is over when no resize has come for this long, ms. */
const TURN_QUIET = 500;

/**
 * The step on screen: the last section (`data-scene`) that starts above the middle of the window (lower on a narrow
 * screen, where the content is below the stage). Turning the device keeps the reader on it, below the story
 * on the block they read. Also: an
 * arrival at an address with an anchor opens its section (the app replaces the pre-rendered markup after the browser has
 * scrolled).
 */
export function useStepScroll(rootRef: RefObject<HTMLElement | null>, navigation: `${NavigationType}` = 'PUSH'): Scene {
  const [scene, setScene] = useState<Scene>('intro');
  // How the page was reached counts once: a later navigation on the page is the router's to handle.
  const [reached] = useState(navigation);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const sections = [...root.querySelectorAll<HTMLElement>('[data-scene]')];
    // What the reader reads, a step or below the story a block and how far into it, and the window it was read in (#878).
    // It changes with a scroll, not with a turn, so turning back finds it also where the page could not be moved there.
    const rest = [...(root.nextElementSibling?.children ?? [])] as HTMLElement[];
    let held: { element: HTMLElement | undefined; into?: number } | undefined;
    let [width, height] = [window.innerWidth, window.innerHeight];
    let frame = 0;
    // While the window is changing its width: the browser may report one turn in several steps.
    let turning = 0;
    let turned = false;
    // A change of the height alone is taken over a while later, the width of a turn may still follow; and where the
    // page itself has put the reader, which is not where they chose to be.
    let heightening = 0;
    let scrolled = false;
    let put: number | undefined;
    const middle = () => window.innerHeight * (window.matchMedia?.(WIDE).matches === false ? 0.75 : 0.55);
    const lastAbove = (elements: HTMLElement[], line: number) => {
      let current = elements[0];
      for (const element of elements) if (element.getBoundingClientRect().top < line) current = element;
      return current;
    };
    const placeNow = () => {
      const line = middle();
      if (!rest.length || root.getBoundingClientRect().bottom >= line) return { element: lastAbove(sections, line) };
      const element = lastAbove(rest, line)!;
      const box = element.getBoundingClientRect();
      return { element, into: (line - box.top) / box.height };
    };
    const show = () => {
      const current = lastAbove(sections, middle());
      if (current) setScene(current.dataset['scene'] as Scene);
    };
    const update = () => {
      show();
      // What moves the page while the window changes, or by the page's own hand, says nothing about the reader.
      if (turning || window.innerWidth !== width || window.scrollY === put) return;
      put = undefined;
      if (heightening) scrolled = true;
      else held = placeNow();
    };
    const putBack = () => {
      const { element, into } = held ?? {};
      if (element) {
        const moved = element !== placeNow().element;
        if (into !== undefined) {
          // Within the same block too: it is several windows tall.
          const box = element.getBoundingClientRect();
          const off = box.top + into * box.height - middle();
          if (moved || Math.abs(off) > window.innerHeight / 4) window.scrollBy({ top: off, behavior: 'instant' });
        } else if (moved) {
          // The opening begins at the top: on a low screen the stage is above its section.
          if (element === sections[0]) window.scrollTo({ top: 0, behavior: 'instant' });
          else element.scrollIntoView?.({ behavior: 'instant' });
        }
      }
      show();
    };
    // Over: the window is what it is now. Also as soon as the reader moves the page themselves: they are not put back.
    const settled = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(turning);
      window.clearTimeout(heightening);
      turning = heightening = 0;
      turned = scrolled = false;
      [width, height] = [window.innerWidth, window.innerHeight];
    };
    const taken = () => {
      if (turning) settled();
    };
    // Turning the device changes the heights, so the same position is another place, and Chromium may snap to the top
    // of the page. A change of the height alone (the browser's bars, a keyboard) is no turn.
    const resize = () => {
      show();
      window.clearTimeout(heightening);
      heightening = 0;
      if (!turning && window.innerWidth === width) {
        heightening = window.setTimeout(() => {
          heightening = 0;
          // Turned by now, its resize still to come: nothing of this window is the reader's place.
          if (window.innerWidth !== width) return;
          height = window.innerHeight;
          if (scrolled) held = placeNow();
          scrolled = false;
        }, TURN_QUIET);
        return;
      }
      scrolled = false;
      turned ||= window.innerWidth !== width && window.innerWidth > window.innerHeight !== width > height;
      cancelAnimationFrame(frame);
      window.clearTimeout(turning);
      // Once the new layout stands and the browser has snapped or clamped, and again once no more resizes come.
      if (turned) frame = requestAnimationFrame(() => (frame = requestAnimationFrame(putBack)));
      const reported = window.innerWidth;
      turning = window.setTimeout(() => {
        // A slow page: the window has changed again and its resize is still to come. Over only with that one, or the
        // turn would pass for a change of the height alone.
        if (window.innerWidth !== reported) return;
        const back = turned;
        settled();
        if (back) {
          putBack();
          put = window.scrollY;
        } else held = placeNow();
      }, TURN_QUIET);
    };
    const inputs = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;
    // A step, or a passage below the story that a link of another page leads to (`data-anchor`).
    const passages = root.parentElement?.querySelectorAll<HTMLElement>('[data-anchor]') ?? [];
    const target = [...sections, ...passages].find((part) => part.id && `#${part.id}` === window.location.hash);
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
    // Nothing remembered (another document in between) and nothing restored by the browser, once it has had its turn:
    // the address says which step.
    let settle = 0;
    const toAddress = () => {
      settle = requestAnimationFrame(() => {
        if (window.scrollY === 0) target?.scrollIntoView?.({ behavior: 'instant' });
      });
    };
    if (!arrival && left === undefined && target) {
      if (document.readyState === 'complete') toAddress();
      else window.addEventListener('load', toAddress, { once: true });
    }
    update();
    // Links travel smoothly only from here on: a smooth scroll to the address's step, the browser's own or ours, ends
    // hundreds of pixels off on a slow machine, where the page still changes under it (snap.css).
    const travel = requestAnimationFrame(() => document.documentElement.setAttribute('data-travel', ''));
    window.addEventListener('scroll', follow, { passive: true });
    window.addEventListener('resize', resize);
    for (const input of inputs) window.addEventListener(input, taken, { passive: true });
    const unwatch = watchWheelSteps(root);
    const unhold = watchSnapHold(root);
    return () => {
      unwatch();
      unhold();
      cancelAnimationFrame(travel);
      cancelAnimationFrame(back);
      cancelAnimationFrame(settle);
      settled();
      window.removeEventListener('load', toAddress);
      document.documentElement.removeAttribute('data-travel');
      window.removeEventListener('scroll', follow);
      window.removeEventListener('resize', resize);
      for (const input of inputs) window.removeEventListener(input, taken);
    };
  }, [rootRef, reached]);
  return scene;
}
