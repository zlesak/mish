const HELD = 'data-snap-held';
const NOTICE = '[data-scene-notice]';

/** Whether every step can be seen whole between what stays at the top and at the bottom of the window. */
function stepsFit(root: HTMLElement): boolean {
  const style = getComputedStyle(document.documentElement);
  const above = parseFloat(style.scrollPaddingTop) || 0;
  const below = parseFloat(style.scrollPaddingBottom) || 0;
  const room = window.innerHeight - above - below;
  // A pixel or two of rounding is no text.
  return [...root.querySelectorAll<HTMLElement>('[data-scene]')].every((step) => step.offsetHeight <= room + 2);
}

/**
 * The page does not snap while a step is taller than its room (a phone, a large font): a swipe would take the reader on
 * past text they have not seen, so it scrolls freely. Nor while a notice stands above the story (#611).
 * Snapping never comes back by itself: switched on again as soon as the steps fit or the notice leaves, it would
 * pull a page resting between two steps. It stays off (snap.css) until the reader's next drag scrolls the page:
 * switched on under a moving finger it takes effect only where that drag ends.
 */
export function watchSnapHold(root: HTMLElement): () => void {
  const html = document.documentElement;
  const main = root.closest('main') ?? document.body;
  const blocked = () => main.querySelector(NOTICE) !== null || !stepsFit(root);
  // Held while the notice still stands, so there is no moment between its leaving and the hold.
  const hold = () => {
    if (blocked()) html.setAttribute(HELD, '');
  };
  const observer = new MutationObserver(hold);
  observer.observe(main, { childList: true });
  // A step grows with its text: the font, the answer of the quiz. Its room follows the window.
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(hold) : undefined;
  for (const step of root.querySelectorAll('[data-scene]')) sizes?.observe(step);
  window.addEventListener('resize', hold);
  hold();

  let touching = false;
  const down = () => (touching = true);
  const up = (event: TouchEvent) => (touching = event.touches.length > 0);
  const scrolled = () => {
    if (touching && html.hasAttribute(HELD) && !blocked()) html.removeAttribute(HELD);
  };
  const passive = { passive: true };
  window.addEventListener('touchstart', down, passive);
  window.addEventListener('touchend', up, passive);
  window.addEventListener('touchcancel', up, passive);
  window.addEventListener('scroll', scrolled, passive);
  return () => {
    observer.disconnect();
    sizes?.disconnect();
    window.removeEventListener('resize', hold);
    window.removeEventListener('touchstart', down);
    window.removeEventListener('touchend', up);
    window.removeEventListener('touchcancel', up);
    window.removeEventListener('scroll', scrolled);
    html.removeAttribute(HELD);
  };
}
