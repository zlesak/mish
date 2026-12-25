// What a page with a large scene beside its text does alike (#613), the chapter reader's and the model detail's: from
// 64rem two columns, narrower the scene on top, sticky in a window tall enough. The styles are each page's own.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from 'react';

/** The width from which text and scene are two columns (the pages' `@media (width >= 64rem)`). */
export const WIDE_QUERY = '(width >= 64rem)';

/**
 * Whether text and scene are two columns now (WIDE_QUERY). Without matchMedia: one column (the order that reads right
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

/**
 * As `useWideLayout`; a change of the layout moves a column in the DOM, which drops the keyboard: it is given back. Only
 * a dropped keyboard: the viewer changes its own buttons with the window too, in the same commit or an earlier one, and
 * has then already put it on the new one.
 */
export function useWideColumns(
  rootRef: RefObject<HTMLElement | null>,
  /** Where the keyboard goes when what held it is not there in the other layout and nothing else took it. */
  instead?: (lost: HTMLElement) => HTMLElement | null | undefined,
): boolean {
  const heldRef = useRef<Element | null>(null);
  const wide = useWideLayout(() => {
    heldRef.current = rootRef.current?.contains(document.activeElement) ? document.activeElement : null;
  });
  useLayoutEffect(() => {
    const element = heldRef.current;
    heldRef.current = null;
    if (!(element instanceof HTMLElement)) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (element.isConnected) element.focus({ preventScroll: true });
    else instead?.(element)?.focus();
  });
  return wide;
}

/** As the viewer asks (@mish/3d-viewer `isWebGL2Available`, whose chunk is not here yet): known before the first draw. */
export function hasNoWebGL2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !gl;
  } catch {
    return true;
  }
}

/** A change of height up to this is the browser's toolbar, not another window. */
const TOOLBAR_PX = 120;
/** A phone (below 40rem of a stylesheet) stacks the viewer's rows below the model, so it needs a taller window. */
const PHONE_PX = 640;
/** The least height of the window, in the size of the text, for the scene to stick. */
const PHONE_LINES = 37.5;
const OTHER_LINES = 30;

interface WindowSize {
  width: number;
  height: number;
  /** The root font size: the text as the reader has set it. */
  text: number;
}

const windowSize = (): WindowSize => ({
  width: window.innerWidth,
  height: window.innerHeight,
  text: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
});

const isAnotherWindow = (a: WindowSize, b: WindowSize) =>
  a.width !== b.width || a.text !== b.text || Math.abs(a.height - b.height) > TOOLBAR_PX;

/**
 * Says whether the window is too low for its text size to keep a narrow scene stuck. It follows from the window and the
 * text size alone, never from what the scene holds, so the scene does not leave the screen under the reader's hand.
 */
export function looseSceneRule(): () => boolean {
  let decided: WindowSize | undefined;
  let loose = false;
  return () => {
    const size = windowSize();
    if (!decided || isAnotherWindow(decided, size)) {
      decided = size;
      loose = size.height < size.text * (size.width < PHONE_PX ? PHONE_LINES : OTHER_LINES);
    }
    return loose;
  };
}

/** Under a scene stuck at the top, what gets the keyboard must not stay behind it. */
export function revealUnderScene(event: FocusEvent, scene: HTMLElement | null | undefined): void {
  if (!scene || getComputedStyle(scene).position !== 'sticky') return;
  const covered = scene.getBoundingClientRect().bottom;
  const box = event.target.getBoundingClientRect();
  if (box.top < covered && box.height < window.innerHeight - covered) event.target.scrollIntoView({ block: 'start' });
}
