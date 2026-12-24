/**
 * A ref for the wrapper of a message about a failed save that stands in the page, away from the bar at the bottom:
 * it is scrolled into view when it appears. The focus stays where it is (#638), and nothing moves for an author who has
 * gone on to another field meanwhile.
 */
export function revealNotice(node: HTMLElement | null): void {
  if (!node) return;
  const active = document.activeElement;
  if (!active || active === document.body || active.closest('[data-mish-save-bar]')) {
    node.scrollIntoView?.({ block: 'nearest' });
  }
}
