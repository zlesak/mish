// #858: "Sbalit model" slides the scene away to the left and the handle slides it back, below two columns. The page
// loses or gains the scene above the text then, and the text gets narrower or wider: the line the reader was reading
// stays where it was on the screen. The scene is only hidden, never made again.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { PLACE_KEPT, WIDE_QUERY } from './useFloatingNav';
import type { SceneSize } from './ReaderColumns';

/** `by`: the control of the text that asked for the change (a term); WebKit does not focus what is tapped. */
export type CollapseMove = (collapse: boolean, apply: () => void, by?: Element) => void;

const SLIDE: KeyframeAnimationOptions = { duration: 200, easing: 'ease-in-out' };
const AWAY = '-100% 0';
/** Where on the screen the reader is taken to read: below a stuck scene of any window. */
const READ_AT = 0.65;
/** A scroll no longer than this since the scene came back is a shake of the finger. */
const SHAKE_PX = 48;
const BLOCKS = 'h1, h2, h3, h4, p, li, figure, pre, table';
/** What a person works with. Not the article: WebKit leaves the focus on it when a term in it is tapped. */
const CONTROLS = 'a[href], button, input, select, textarea, summary';

export interface Place {
  target: Element;
  /** How far down the target the point is, 0 to 1; a narrower text makes it taller. */
  share: number;
  /** The point's height on the screen. */
  at: number;
  /** The height of the window it was taken in. */
  height: number;
  /** A chosen or focused control of the text: it must not end up under the scene. */
  focused: boolean;
}

/**
 * A focused control of the text (the term that was chosen), else the block being read. `active` null: the block being
 * read, whatever has the focus.
 */
export function takePlace(text: HTMLElement, active: Element | null = document.activeElement): Place {
  const focused = active !== null && text.contains(active) && active.matches(CONTROLS);
  const read = window.innerHeight * READ_AT;
  const target =
    (focused ? active : null) ??
    [...text.querySelectorAll(BLOCKS)].find(
      (block) => block.getClientRects().length > 0 && block.getBoundingClientRect().bottom > read,
    ) ??
    text;
  const box = target.getBoundingClientRect();
  const at = focused ? box.top : Math.max(read, box.top);
  return {
    target,
    at,
    height: window.innerHeight,
    focused,
    share: box.height ? Math.min(1, (at - box.top) / box.height) : 0,
  };
}

const moveBy = (top: number) => {
  if (Math.abs(top) >= 1) window.scrollBy({ top, behavior: 'instant' });
};

/** In a window that got lower meanwhile the point comes back where one reads in it, not below its end. */
export function keepPlace({ target, share, at, height }: Place): void {
  const box = target.getBoundingClientRect();
  const to = window.innerHeight < height ? Math.min(at, window.innerHeight * READ_AT) : at;
  moveBy(box.top + share * box.height - to);
}

/**
 * The scene that came back is on the screen, whole, and not over the focused control. Returns whether the page had to
 * leave the reader's line for it: where the scene does not stick (a low window, large text), or below the chapter's
 * text.
 */
function showScene(model: HTMLElement, { target, focused }: Place): boolean {
  const style = getComputedStyle(model);
  const sticks = style.position === 'sticky';
  const stuckAt = sticks ? parseFloat(style.top) || 0 : (document.querySelector('header')?.offsetHeight ?? 0);
  const top = model.getBoundingClientRect().top;
  const left = top < stuckAt - 1;
  if (left) moveBy(top - stuckAt);
  if (focused && sticks) {
    // With the header reckoned in also where it is away just now: a scroll back up brings it, and the scene moves down.
    const header = document.querySelector('header')?.offsetHeight ?? 0;
    const under = target.getBoundingClientRect().top - header - model.getBoundingClientRect().height;
    if (under < 0) moveBy(under);
  }
  return left;
}

const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Takes over `size`'s changes of `collapsed`. Returns what the two buttons call first: the keyboard then goes from one
 * to the other.
 */
export function useCollapseMove({
  textRef,
  barRef,
  handleRef,
  size,
}: {
  textRef: RefObject<HTMLElement | null>;
  /** The bar of the scene, which holds "Sbalit model". */
  barRef: RefObject<HTMLElement | null>;
  handleRef: RefObject<HTMLElement | null>;
  size: SceneSize;
}): () => void {
  const { collapsed, moveRef } = size;
  const pressedRef = useRef(false);
  const placeRef = useRef<Place | null>(null);
  const leavingRef = useRef<Animation | null>(null);
  /** The line left for the scene, to go back to with "Sbalit model" while the reader has not scrolled on. */
  const leftRef = useRef<{ place: Place; y: number } | null>(null);

  useEffect(() => {
    moveRef.current = (collapse, apply, by) => {
      if (window.matchMedia?.(WIDE_QUERY).matches) return apply();
      if (leavingRef.current) return undefined;
      const change = () => {
        const left = leftRef.current;
        leftRef.current = null;
        if (collapse && left && Math.abs(window.scrollY - left.y) < SHAKE_PX) placeRef.current = left.place;
        else if (textRef.current) placeRef.current = takePlace(textRef.current, by);
        apply();
      };
      const model = barRef.current?.parentElement;
      if (!collapse || !model?.animate || still()) return change();
      leavingRef.current = model.animate([{ translate: '0 0' }, { translate: AWAY }], { ...SLIDE, fill: 'forwards' });
      void leavingRef.current.finished.then(change, change);
      return undefined;
    };
    return () => {
      moveRef.current = null;
    };
  }, [moveRef, textRef, barRef]);

  useLayoutEffect(() => {
    const place = placeRef.current;
    const pressed = pressedRef.current;
    placeRef.current = null;
    pressedRef.current = false;
    leavingRef.current?.cancel();
    leavingRef.current = null;
    if (!place) return;
    const model = barRef.current?.parentElement;
    keepPlace(place);
    if (!collapsed && model) {
      if (showScene(model, place)) leftRef.current = { place, y: window.scrollY };
      if (!still()) model.animate?.([{ translate: AWAY }, { translate: '0 0' }], SLIDE);
    }
    window.dispatchEvent(new Event(PLACE_KEPT));
    if (!pressed) return;
    const holder = collapsed ? handleRef.current : barRef.current;
    holder?.querySelector<HTMLElement>('button[aria-expanded]')?.focus({ preventScroll: true });
  }, [collapsed, barRef, handleRef]);

  return () => {
    pressedRef.current = true;
  };
}
