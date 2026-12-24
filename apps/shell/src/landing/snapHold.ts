const HELD = 'data-snap-held';
const NOTICE = '[data-scene-notice]';

/**
 * Snapping never comes back by itself (#611): switched on again as soon as a notice above the story leaves, it would
 * pull a page resting between two steps. After a notice it stays off (snap.css) until the reader's next drag scrolls
 * the page: switched on under a moving finger it takes effect only where that drag ends.
 */
export function watchSnapHold(root: HTMLElement): () => void {
  const html = document.documentElement;
  const main = root.closest('main') ?? document.body;
  const noticed = () => main.querySelector(NOTICE) !== null;
  // Held while the notice still stands, so there is no moment between its leaving and the hold.
  const hold = () => {
    if (noticed()) html.setAttribute(HELD, '');
  };
  const observer = new MutationObserver(hold);
  observer.observe(main, { childList: true });
  hold();

  let touching = false;
  const down = () => (touching = true);
  const up = (event: TouchEvent) => (touching = event.touches.length > 0);
  const scrolled = () => {
    if (touching && !noticed()) html.removeAttribute(HELD);
  };
  const passive = { passive: true };
  window.addEventListener('touchstart', down, passive);
  window.addEventListener('touchend', up, passive);
  window.addEventListener('touchcancel', up, passive);
  window.addEventListener('scroll', scrolled, passive);
  return () => {
    observer.disconnect();
    window.removeEventListener('touchstart', down);
    window.removeEventListener('touchend', up);
    window.removeEventListener('touchcancel', up);
    window.removeEventListener('scroll', scrolled);
    html.removeAttribute(HELD);
  };
}
