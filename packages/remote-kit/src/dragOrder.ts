// Dragging an item of a list to another place by its handle, with a mouse, a finger or a pen (#994). Pointer events,
// not the browser's drag and drop, which touch screens do not give a page. The keyboard and the item's menu do the
// same (WCAG 2.5.7), so the handle is no stop of its own.

/** This close to an edge of the window the page scrolls under the drag. */
const EDGE_TOP_PX = 72;
const EDGE_BOTTOM_PX = 112;
const SCROLL_PX = 12;
/** Nothing is a drag until the pointer is this far from where it was pressed: a hand is never quite still. */
const SLOP_PX = 8;

/** One drag at a time: a second finger on another grip starts none. */
let running = false;

export interface DragStart {
  button: number;
  pointerId: number;
  clientY: number;
  preventDefault: () => void;
}

export const ALT_ARROWS = { up: 'Alt ↑', down: 'Alt ↓' } as const;

/** -1 for Alt+↑, 1 for Alt+↓, else 0. For the items of a list only, never for a field. */
export function altArrow(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): -1 | 0 | 1 {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  return event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
}

/**
 * `items`: the list's items in their order, read again at every step. The one at `from` is dragged, whatever becomes of
 * its place meanwhile. Once the pointer has left the place of the press it is marked `data-dragging`, the one it would
 * go before or after `data-drop`; `drop` gets the new position, and is not called for the old one or for a drag that
 * was given up (Escape, a release that never came).
 */
export function startDrag(
  start: DragStart,
  items: () => readonly HTMLElement[],
  from: number,
  drop: (to: number) => void,
) {
  if (start.button !== 0) return;
  // No text is selected by the move, and no scroll starts under a finger (the handle's `touch-action`).
  start.preventDefault();
  const dragged = items()[from];
  if (running || !dragged) return;
  running = true;
  let y = start.clientY;
  // The lowest and the highest place since, to tell which way the pointer goes.
  let low = y;
  let high = y;
  let dragging = false;
  let to = from;
  let frame = 0;
  const unmark = () =>
    items().forEach((item) => {
      delete item.dataset['drop'];
      delete item.dataset['dragging'];
    });
  const mark = () => {
    const list = items();
    const at = list.indexOf(dragged);
    unmark();
    // The new position: how many of the other items have their middle above the pointer.
    to = list.filter((item) => {
      const box = item.getBoundingClientRect();
      return item !== dragged && box.top + box.height / 2 < y;
    }).length;
    if (at < 0) return;
    dragged.dataset['dragging'] = '';
    const target = list[to];
    if (to !== at && target) target.dataset['drop'] = to < at ? 'before' : 'after';
  };
  // An edge scrolls only for a pointer that has moved towards it: a press beside it is no wish to go there.
  const scroll = () => {
    const by =
      y < EDGE_TOP_PX && low - y >= SLOP_PX
        ? -SCROLL_PX
        : y > window.innerHeight - EDGE_BOTTOM_PX && y - high >= SLOP_PX
          ? SCROLL_PX
          : 0;
    if (by) {
      window.scrollBy(0, by);
      mark();
    }
    frame = requestAnimationFrame(scroll);
  };
  const end = (dropped: boolean) => {
    running = false;
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('lostpointercapture', cancel);
    window.removeEventListener('pointerdown', cancel, true);
    window.removeEventListener('keydown', key, true);
    const drops = dropped && dragging;
    // Where the items are now.
    if (drops) mark();
    unmark();
    const at = items().indexOf(dragged);
    if (drops && at >= 0 && to !== at) drop(to);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    // The release was lost, to a context menu for one.
    if (event.buttons === 0) return end(false);
    y = event.clientY;
    low = Math.max(low, y);
    high = Math.min(high, y);
    dragging ||= Math.abs(y - start.clientY) >= SLOP_PX;
    if (!dragging) return;
    mark();
    frame ||= requestAnimationFrame(scroll);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId === start.pointerId) end(true);
  };
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === start.pointerId) end(false);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    end(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('lostpointercapture', cancel);
  // A new press of the same pointer: its release was lost. (This press has passed the window already.)
  window.addEventListener('pointerdown', cancel, true);
  window.addEventListener('keydown', key, true);
}
