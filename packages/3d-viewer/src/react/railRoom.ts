import { useLayoutEffect, type RefObject } from 'react';

/** Room kept between the rail and the camera panel below it (CSS px, --mish-space-2). */
const GAP = 8;

/**
 * Caps the left rail (comboboxes, appearance) so it ends above the camera panel when the two share the stage's width
 * (VUI R2, DEVCR M1: an open "Vzhled" at 640–700 px lay under the opened panel – 1280 px at 200 % zoom is 640 px). The
 * cap is the `--rail-room` property the stylesheet reads; the appearance then scrolls inside the rail. Where the panel
 * is clear of the rail (a wide stage, a folded panel) or the rail has no box (narrow layout: `display: contents`, the
 * panel below the model) there is no cap.
 */
export function measureRailRoom(rail: HTMLElement): void {
  // Before the stylesheet is there nothing is to cap, and reading the geometry then makes WebKit report a
  // "ResizeObserver loop".
  if (getComputedStyle(rail).position === 'static') return;
  const controls = rail.parentElement?.querySelector<HTMLElement>('[data-camera-panel]');
  const box = rail.getBoundingClientRect();
  const panel = controls?.getBoundingClientRect();
  // Only the inline overlap counts: the rail is as tall as the stage, so it always reaches the panel's height.
  if (!panel || box.width === 0 || panel.left >= box.right) rail.style.removeProperty('--rail-room');
  else rail.style.setProperty('--rail-room', `${Math.max(0, Math.floor(panel.top - box.top - GAP))}px`);
}

/** Measures whenever the stage or the camera panel (opened, folded) changes size, the first time on mount. */
export function useRailRoom(railRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const rail = railRef.current;
    const stage = rail?.parentElement;
    if (!rail || !stage) return undefined;
    // A ResizeObserver reports every target once on observe(): that is the first measurement, before the first paint.
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => measureRailRoom(rail));
    observer.observe(stage);
    const controls = stage.querySelector('[data-camera-panel]');
    if (controls) observer.observe(controls);
    return () => observer.disconnect();
  }, [railRef]);
}
