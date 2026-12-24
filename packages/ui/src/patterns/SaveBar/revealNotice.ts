/**
 * A ref for the wrapper of a message about a failed save that stands in the page, away from the bar at the bottom:
 * it is scrolled into view when it appears. The focus stays where it is (#638), and nothing moves for an author who has
 * gone on to another field meanwhile.
 */
export function revealNotice(node: HTMLElement | null): void {
  if (!node) return;
  // After the focus has gone back to the button that saves (useFailureFocus), which may scroll to it: in a low window
  // the bar is in the page, far from the message. Two frames: the effect that moves the focus runs after the first.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (node.isConnected && (!active || active === document.body || active.closest('[data-mish-save-bar]'))) {
        node.scrollIntoView?.({ block: 'nearest' });
      }
    }),
  );
}
