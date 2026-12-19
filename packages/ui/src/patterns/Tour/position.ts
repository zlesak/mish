// Where the tour's bubble goes (#456): below its target, else above it, else docked to the bottom of the screen. Our
// own placement instead of React Aria's popover, which closes on scroll (#452 review): the tour must survive page and
// stage scrolling and follow its target.

export type TourPlacement = 'below' | 'above' | 'docked';

export interface TourRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface TourPosition {
  placement: TourPlacement;
  /** Viewport coordinates of the bubble's top left corner (fixed positioning); none when docked. */
  top?: number;
  left?: number;
}

/** Below this viewport width the bubble is docked to the bottom of the screen (320 px phones, WCAG 1.4.10). */
export const DOCK_BELOW_PX = 480;
/** Distance between the target and the bubble. */
export const TOUR_GAP_PX = 12;
/** Distance kept from the viewport's edges. */
export const TOUR_MARGIN_PX = 8;

export function placeBubble({
  target,
  bubble,
  viewport,
  dockBelow = DOCK_BELOW_PX,
}: {
  /** The target's box, or null for a step without one. */
  target: TourRect | null;
  bubble: { width: number; height: number };
  viewport: { width: number; height: number };
  dockBelow?: number;
}): TourPosition {
  if (!target || viewport.width < dockBelow) return { placement: 'docked' };
  const maxLeft = Math.max(TOUR_MARGIN_PX, viewport.width - bubble.width - TOUR_MARGIN_PX);
  const left = Math.min(Math.max(target.left, TOUR_MARGIN_PX), maxLeft);
  const below = target.bottom + TOUR_GAP_PX;
  if (below + bubble.height <= viewport.height - TOUR_MARGIN_PX && below >= TOUR_MARGIN_PX) {
    return { placement: 'below', top: below, left };
  }
  const above = target.top - TOUR_GAP_PX - bubble.height;
  if (above >= TOUR_MARGIN_PX && target.top <= viewport.height) return { placement: 'above', top: above, left };
  // A target taller than the room left (a long list) or out of view: the bubble waits at the bottom of the screen.
  return { placement: 'docked' };
}
