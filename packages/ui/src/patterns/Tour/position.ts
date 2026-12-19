// Where the tour's bubble goes (#456): below its target, else above it, else docked to the bottom of the screen. On a
// narrow screen (where it is always docked) it goes to the top instead when the bottom would cover the start of a
// target the page cannot scroll any higher (#474). Our own placement instead of React Aria's
// popover, which closes on scroll (#452 review): the tour must survive page and stage scrolling and follow its target.

/**
 * `docked-top`: narrow screens only – docked to the top of the screen, away from a target whose start the bottom dock
 * would cover and which the page cannot scroll higher (#474).
 */
export type TourPlacement = 'below' | 'above' | 'docked' | 'docked-top';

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
/** The start of a target (its heading, a list's first row) that a docked bubble keeps clear (#474). */
export const TOUR_TARGET_START_PX = 48;

interface PlacementInput {
  /** The target's box, or null for a step without one. */
  target: TourRect | null;
  bubble: { width: number; height: number };
  viewport: { width: number; height: number };
  dockBelow?: number;
  /**
   * The page is scrolled as far down as it goes, so the target cannot come any higher. Until then (the step's own
   * scroll is still bringing the target up) the bubble stays at the bottom: deciding the top earlier made it jump to
   * the top and back while the scroll ran (#474 review).
   */
  scrolledToEnd?: boolean;
}

/**
 * Docked on a narrow screen: to the bottom of the screen, unless the target's start is in view and under the bottom
 * dock, the top of the screen is clear of it and the page cannot scroll it any higher (a target at the end of the
 * page): then to the top, away from the target (#474).
 */
function dockNarrow(
  target: TourRect | null,
  bubble: { height: number },
  viewport: { height: number },
  scrolledToEnd: boolean,
): TourPosition {
  if (!target || !scrolledToEnd || target.top < 0 || target.top >= viewport.height) return { placement: 'docked' };
  const bottomDock = viewport.height - TOUR_MARGIN_PX - bubble.height;
  const startCovered = target.top + TOUR_TARGET_START_PX > bottomDock;
  const topClear = target.top >= TOUR_MARGIN_PX + bubble.height + TOUR_GAP_PX;
  return { placement: startCovered && topClear ? 'docked-top' : 'docked' };
}

export function placeBubble({
  target,
  bubble,
  viewport,
  dockBelow = DOCK_BELOW_PX,
  scrolledToEnd = false,
}: PlacementInput): TourPosition {
  if (!target) return { placement: 'docked' };
  if (viewport.width < dockBelow) return dockNarrow(target, bubble, viewport, scrolledToEnd);
  const maxLeft = Math.max(TOUR_MARGIN_PX, viewport.width - bubble.width - TOUR_MARGIN_PX);
  const left = Math.min(Math.max(target.left, TOUR_MARGIN_PX), maxLeft);
  const below = target.bottom + TOUR_GAP_PX;
  if (below + bubble.height <= viewport.height - TOUR_MARGIN_PX && below >= TOUR_MARGIN_PX) {
    return { placement: 'below', top: below, left };
  }
  const above = target.top - TOUR_GAP_PX - bubble.height;
  if (above >= TOUR_MARGIN_PX && target.top <= viewport.height) return { placement: 'above', top: above, left };
  // A target taller than the room left (a long list, scrolled to its start: scrollAlignment) or out of view: the bubble
  // waits at the bottom of the screen. Never at the top here: a target whose start the top dock would keep clear has
  // room for the bubble above it, which the branch above already took.
  return { placement: 'docked' };
}

/**
 * How the target of a step is scrolled into view (#474). Centred when the bubble then fits below or above it (or, on a
 * narrow screen, the bottom dock stays clear of it); a target too tall for that (a long list) is scrolled to its start
 * instead: centred, its first rows would leave the screen and the docked bubble would cover the rest.
 */
export function scrollAlignment({
  target,
  bubble,
  viewport,
}: {
  target: TourRect;
  bubble: { height: number };
  viewport: { height: number };
}): 'center' | 'start' {
  const height = target.bottom - target.top;
  // Centred, the target ends half its height below the middle; the bubble (with its gap and margin) must fit under it.
  const fitsCentred = height / 2 + TOUR_GAP_PX + bubble.height + TOUR_MARGIN_PX <= viewport.height / 2;
  return fitsCentred ? 'center' : 'start';
}
