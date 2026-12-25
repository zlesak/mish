import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Room kept between the rail and the camera panel below it (CSS px, --mish-space-2). */
const GAP = 8;

/** The least width beside the camera panel in which the row of the selection stays beside it (CSS px). */
const ROW_ROOM = 256;

/** The least height of the rail that holds the panel "Textura a oblasti" and an open "Vzhled" together (rem, #668). */
const BOTH_REM = 30;

/** From this width of the stage the page of a model has its panel open from the start (rem, #668). */
const WIDE_STAGE_REM = 50;

const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/** Whether the panel and an open "Vzhled" both fit the rail; a rail that has no height to read holds both. */
export function railHoldsBoth(rail: HTMLElement): boolean {
  const { height } = rail.getBoundingClientRect();
  return height === 0 || height >= BOTH_REM * rem();
}

/** Whether the stage is wide enough for a panel open from the start; `null` for a stage without a layout (hidden). */
export const stageIsWide = (stage: HTMLElement): boolean | null =>
  stage.clientWidth === 0 ? null : stage.clientWidth >= WIDE_STAGE_REM * rem();

/**
 * Keeps the row of the selection (#668) clear of the camera panel: in the width left of it, and where that is too
 * narrow above it. Writes nothing where the panel lies below the model (narrow layout).
 */
function placeRow(row: HTMLElement, stage: HTMLElement, panel: DOMRect | undefined, beside: boolean): void {
  const bounds = stage.getBoundingClientRect();
  if (!panel || !beside) {
    row.style.removeProperty('--row-end');
    row.style.removeProperty('--row-bottom');
    return;
  }
  const end = Math.max(0, Math.ceil(bounds.right - panel.left));
  const fits = bounds.width - end >= ROW_ROOM;
  row.style.setProperty('--row-end', `${fits ? end : 0}px`);
  row.style.setProperty('--row-bottom', `${fits ? 0 : Math.max(0, Math.ceil(bounds.bottom - panel.top))}px`);
}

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
  const stage = rail.closest<HTMLElement>('[data-tip-bounds]');
  if (!stage) return;
  const controls = stage.querySelector<HTMLElement>('[data-camera-panel]');
  const row = stage.querySelector<HTMLElement>('[data-selection-row]');
  const panel = controls?.getBoundingClientRect();
  const styled = getComputedStyle(rail).position !== 'static';
  if (!styled) return;
  const box = rail.getBoundingClientRect();
  if (row) placeRow(row, stage, panel, box.width > 0);
  const line = row && !row.hasAttribute('data-empty') ? row.getBoundingClientRect() : undefined;
  // Only the inline overlap counts: the rail is as tall as the stage, so it always reaches their height.
  const tops = [panel, line].flatMap((r) => (r && box.width > 0 && r.left < box.right ? [r.top] : []));
  if (tops.length === 0) rail.style.removeProperty('--rail-room');
  else rail.style.setProperty('--rail-room', `${Math.max(0, Math.floor(Math.min(...tops) - box.top - GAP))}px`);
}

/**
 * Measures whenever the stage or the camera panel (opened, folded) changes size, the first time on mount; `measured`
 * then hears of it. A report is measured in the next frame: written inside its delivery, the row's own size changes in
 * it ("ResizeObserver loop", #808).
 */
export function useRailRoom(
  railRef: RefObject<HTMLElement | null>,
  narrow: boolean,
  measured?: (stage: HTMLElement) => void,
): void {
  const heardRef = useRef(measured);
  useLayoutEffect(() => {
    heardRef.current = measured;
  });
  useLayoutEffect(() => {
    const rail = railRef.current;
    const stage = rail?.closest<HTMLElement>('[data-tip-bounds]');
    if (!rail || !stage) return undefined;
    const dock = rail.closest<HTMLElement>('[data-viewer-dock]');
    if (typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    const measure = () => {
      measureRailRoom(rail);
      // What a phone's full screen opens lies over the model, right above the bar.
      if (narrow && dock) stage.style.setProperty('--dock-height', `${dock.offsetHeight}px`);
      heardRef.current?.(stage);
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    // At once, before the first paint: nothing jumps, nor is pressed where it will not stay.
    measure();
    observer.observe(stage);
    for (const part of stage.querySelectorAll('[data-viewer-dock], [data-camera-panel], [data-selection-row]'))
      observer.observe(part);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [railRef, narrow]);
}
