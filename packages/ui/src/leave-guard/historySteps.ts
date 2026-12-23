/**
 * A cancelable event on `window` for every step of the browser's history, sent before the router learns of it: a leave
 * guard that cancels it keeps the router where it is.
 */
export const HISTORY_STEP_EVENT = 'mish:history-step';

let watching = false;

/**
 * Called once by the host before its router mounts: `popstate` listeners of `window` run in the order they were added,
 * and the leave guard's code arrives long after the router's. It also gives the entry a plain fragment link creates
 * (the skip link) the number the router gives its own (`history.state.idx`), so that steps can still be counted.
 */
export function watchHistorySteps(): void {
  if (watching) return;
  watching = true;
  /** The entry a link with a fragment was last clicked on. */
  let clicked: { idx: number; href: string } | null = null;
  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('a[href*="#"]')) return;
      const idx = (window.history.state as { idx?: number } | null)?.idx;
      clicked = idx === undefined ? null : { idx, href: window.location.href };
    },
    true,
  );
  window.addEventListener('popstate', (event) => {
    // A step to a new fragment of the clicked page: an entry with no state yet.
    if (!window.history.state && clicked && window.location.href.split('#')[0] === clicked.href.split('#')[0]) {
      const same = window.location.href === clicked.href;
      window.history.replaceState({ idx: clicked.idx + (same ? 0 : 1) }, '');
    }
    clicked = null;
    if (!window.dispatchEvent(new Event(HISTORY_STEP_EVENT, { cancelable: true }))) event.stopImmediatePropagation();
  });
}
