import { WIDE_QUERY } from './useFloatingNav';
import styles from './Reader.module.css';

/** What the floating bar keeps under it (--mish-space-4). */
const GAP_PX = 16;

/**
 * Brings `range` into the middle of the part of the window the text has to itself: below the header and, narrower, the
 * scene stuck under it; above the bar floating at the bottom and the cookie bar. Both bars are reckoned with even where
 * they are out of sight just now, as the scroll itself brings them.
 */
export function revealInText(range: Range): void {
  const element = range.startContainer.parentElement;
  // First the boxes that scroll by themselves (a wide table, code).
  element?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  const columns = element?.closest(`.${styles.columns}`);
  if (!columns || typeof range.getBoundingClientRect !== 'function') return;
  const model = columns.querySelector<HTMLElement>(`:scope > .${styles.model}`);
  const above = model && !window.matchMedia?.(WIDE_QUERY).matches && getComputedStyle(model).position === 'sticky';
  const top = (document.querySelector('header')?.offsetHeight ?? 0) + (above ? model.offsetHeight : 0);
  const bar = columns.querySelector<HTMLElement>(`.${styles.nextPrev}`)?.offsetHeight ?? 0;
  const cookie = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mish-cookie-bar-height'));
  const hit = range.getBoundingClientRect();
  const bottom = Math.max(window.innerHeight - bar - GAP_PX - (cookie || 0), top + hit.height + GAP_PX);
  window.scrollBy({ top: hit.top + hit.height / 2 - (top + bottom) / 2, behavior: 'instant' });
}
