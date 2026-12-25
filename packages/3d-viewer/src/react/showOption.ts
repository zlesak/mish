/** Scrolls `view` until `target` is in it, not so far that `keep` would leave at the top. */
function scrollInto(view: Element, target: Element, keep?: Element): void {
  const at = target.getBoundingClientRect();
  const shown = view.getBoundingClientRect();
  if (at.top < shown.top) view.scrollTop -= shown.top - at.top;
  else if (at.bottom > shown.bottom) {
    const room = keep ? Math.max(0, keep.getBoundingClientRect().top - shown.top) : Infinity;
    view.scrollTop += Math.min(at.bottom - shown.bottom, room);
  }
}

/**
 * Brings an option of the list of areas into view (#668) by scrolling the list, never the page. The panel around it
 * scrolls only while the search has the focus (a low stage with large text): the search stays in sight.
 */
export function showOption(list: Element, option: Element): void {
  scrollInto(list, option);
  const search = document.activeElement;
  const panel = list.closest('[data-panel-content]');
  if (!panel || !search?.matches('[data-area-search]')) return;
  scrollInto(panel, search);
  scrollInto(panel, option, search);
}
