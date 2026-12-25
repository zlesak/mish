/** Room kept between an open list and the edge of the window (CSS px). */
const MARGIN = 8;
/** The list never shrinks below this (CSS px): about two options. */
const MIN_HEIGHT = 96;
const MAX_HEIGHT = 256;

export const topLayerSupported = (): boolean =>
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

/**
 * Shows `list` (a `popover="manual"`) in the top layer at `box`: below it, or above where there is more room there.
 * It follows scrolling and resizing until the returned cleanup hides it.
 */
export function placeTopLayer(list: HTMLElement, box: HTMLElement): () => void {
  const place = (event?: Event) => {
    if (event?.target === list) return;
    const at = box.getBoundingClientRect();
    const view = window.visualViewport;
    const top = view?.offsetTop ?? 0;
    const below = top + (view?.height ?? window.innerHeight) - at.bottom - MARGIN;
    const above = at.top - top - MARGIN;
    const wanted = Math.min(MAX_HEIGHT, list.scrollHeight);
    const down = below >= wanted || below >= above;
    Object.assign(list.style, {
      left: `${at.left}px`,
      width: `${at.width}px`,
      maxHeight: `${Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, down ? below : above))}px`,
      top: down ? `${at.bottom}px` : 'auto',
      bottom: down ? 'auto' : `${document.documentElement.clientHeight - at.top}px`,
    });
  };
  // The list may not be hidden any more for its own height to be read.
  if (!list.matches(':popover-open')) list.showPopover();
  place();
  const view = window.visualViewport;
  document.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  view?.addEventListener('resize', place);
  return () => {
    document.removeEventListener('scroll', place, true);
    window.removeEventListener('resize', place);
    view?.removeEventListener('resize', place);
    if (list.isConnected && list.matches(':popover-open')) list.hidePopover();
  };
}
