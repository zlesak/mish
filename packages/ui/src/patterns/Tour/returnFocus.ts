import { isShown } from './target';

/** How long after the end of the tour the focus follows the element it went back to through a remount (#482). */
export const RETURN_FOCUS_FOLLOW_MS = 10_000;

/** The follow of the last tour that ended, if it still runs: one at a time (a new tour, or its end, stops it). */
let current: (() => void) | null = null;

/** Stops the follow of the last tour that ended (a new tour starts; tests). */
export function stopReturnFocus(): void {
  current?.();
}

/** An element the focus can go back to: in the page, shown (not in a collapsed menu) and not <body>. */
function usable(element: Element | null | undefined): element is HTMLElement {
  return (
    element instanceof HTMLElement && element.isConnected && element !== element.ownerDocument.body && isShown(element)
  );
}

/**
 * The end of the tour: the focus goes back to the element focused before it (`opener`), or to `fallback()` when that
 * one is gone or hidden (the tour walked to another page). #482: the page the tour ends on may still be loading – a lazy
 * page's placeholder is a page of its own, with its own header – so the element the focus went to can leave the
 * document right after, together with the placeholder, and the focus would drop to <body>. For `followMs` the focus
 * follows: when the element holding it is removed and nothing else has the focus, `fallback()` is asked again (the
 * element of the page that replaced it). It stops for good once the focus moves anywhere else (a focus elsewhere, or
 * leaving the element while it stays in the page: a click on plain text), so it never takes the focus back from the
 * user or from the page a navigation focused.
 */
export function returnFocus(
  opener: Element | null,
  fallback: (() => HTMLElement | null | undefined) | undefined,
  followMs = RETURN_FOCUS_FOLLOW_MS,
): void {
  stopReturnFocus();
  const doc = opener?.ownerDocument ?? document;
  let held: HTMLElement | null = null;
  // Focuses the element and holds it; an element that does not take the focus (disabled, not rendered) is not held.
  const take = (element: Element | null | undefined): boolean => {
    if (!usable(element)) return false;
    const previous = held;
    held = element;
    element.focus();
    if (doc.activeElement === element) return true;
    held = previous;
    return false;
  };
  if (!take(opener) && !take(fallback?.())) return;
  if (!fallback) return;

  const stop = () => {
    if (current === stop) current = null;
    observer.disconnect();
    clearTimeout(timer);
    doc.removeEventListener('focus', onFocusIn, true);
    doc.removeEventListener('blur', onFocusOut, true);
  };
  // `focus` and `blur` in the capture phase (they do not bubble), so the element's own events are seen as they happen.
  const onFocusIn = (event: FocusEvent) => {
    if (event.target !== held) stop();
  };
  // Left while it stays in the page (a click on plain text, blur()). A removal with the page is not a move: Chromium
  // fires blur for it too, while the element is still connected, so this is decided once the DOM change is done.
  const onFocusOut = (event: FocusEvent) => {
    const left = event.target;
    if (left !== held) return;
    queueMicrotask(() => {
      if (held !== null && left === held && held.isConnected && doc.activeElement !== held) stop();
    });
  };
  const observer = new MutationObserver(() => {
    if (!held || held.isConnected) return;
    const active = doc.activeElement;
    if (active && active !== doc.body) {
      stop();
      return;
    }
    // Not there yet (the new page still on its way): the next change of the page tries again.
    take(fallback());
  });
  const timer = setTimeout(stop, followMs);
  doc.addEventListener('focus', onFocusIn, true);
  doc.addEventListener('blur', onFocusOut, true);
  observer.observe(doc.body, { childList: true, subtree: true });
  current = stop;
}
