/**
 * Scrolling in steps with a wheel or a trackpad (#611): once such a movement has rested between two stops, the page goes
 * on to the next one in its direction, never back. There is no native snap with a mouse or a trackpad: it would return a
 * short movement, and it cannot be switched per input without racing the browser. Keys, the scrollbar, fragments and
 * focus scroll as the browser does; a device that is only touched has the native snap (snap.css). The wheel is only
 * listened to, never prevented.
 */

/** Where the page finishes a wheel movement: not in a low window (also 400 % zoom), not with reduced motion. */
export const STEPPING = '(height >= 36rem) and (prefers-reduced-motion: no-preference)';
/** How long the page stands still before the movement is taken as over, ms. */
export const WHEEL_IDLE = 150;
const SCROLL_KEYS = /^(Arrow|Page|Home$|End$| $)/;
/** So close to a stop the page is left there, or taken the rest of the way, px. */
const SLACK = 24;

/** Where the page may rest: a point, or for a step taller than the window the range in which it is read. */
export interface Stop {
  readonly start: number;
  readonly end: number;
}

/** Where to go from a rest at `y` after a movement down (1) or up (-1); null to stay. `stops` are in page order. */
export function finishScroll(y: number, direction: 1 | -1, stops: readonly Stop[]): number | null {
  if (stops.some((stop) => y >= stop.start && y <= stop.end)) return null;
  // Just past a stop in the direction of the movement: close enough, and the page does not go back.
  const past = (stop: Stop) => (direction > 0 ? y - stop.end : stop.start - y);
  if (stops.some((stop) => past(stop) > 0 && past(stop) <= SLACK)) return null;
  const to = direction > 0 ? stops.find((stop) => stop.start > y)?.start : stops.findLast((stop) => stop.end < y)?.end;
  return to === undefined || Math.abs(to - y) < 1 ? null : to;
}

/** The stops of the story: its steps and, as one long rest, what follows it. */
export function measureStops(root: HTMLElement): Stop[] {
  const style = getComputedStyle(document.documentElement);
  const above = parseFloat(style.scrollPaddingTop) || 0;
  const below = parseFloat(style.scrollPaddingBottom) || 0;
  const last = document.documentElement.scrollHeight - window.innerHeight;
  const within = (position: number) => Math.round(Math.min(Math.max(position, 0), last));
  const stops: Stop[] = [...root.querySelectorAll<HTMLElement>('[data-scene]')].map((step) => {
    const box = step.getBoundingClientRect();
    const start = within(box.top + window.scrollY - above);
    return { start, end: Math.max(start, within(box.bottom + window.scrollY - window.innerHeight + below)) };
  });
  // The top of the page belongs to the opening: what stands above it (a notice) is in sight there.
  if (stops[0]) stops[0] = { start: 0, end: stops[0].end };
  const rest = root.nextElementSibling;
  if (rest) stops.push({ start: within(rest.getBoundingClientRect().top + window.scrollY - above), end: Infinity });
  return stops;
}

export function watchWheelSteps(root: HTMLElement, measure = measureStops): () => void {
  let timer: number | undefined;
  /** A wheel movement that has not rested yet, and whether the page has moved with it. */
  let direction: 1 | -1 | null = null;
  let moved = false;
  /** Where the page is finishing the movement itself. */
  let finishing: number | null = null;

  const wait = (then: () => void) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(then, WHEEL_IDLE);
  };
  const arrived = () => {
    finishing = null;
  };
  const rested = () => {
    const to = direction && moved ? finishScroll(window.scrollY, direction, measure(root)) : null;
    direction = null;
    if (to === null) return;
    finishing = to;
    wait(arrived);
    window.scrollTo({ top: to, behavior: 'smooth' });
  };
  /** A new notch takes over: the page's own movement stops where it is. Says whether there was one under way. */
  const takeOver = () => {
    const under = finishing !== null && Math.abs(window.scrollY - finishing) > 1;
    if (under) window.scrollTo({ top: window.scrollY, behavior: 'instant' });
    finishing = null;
    return under;
  };
  // A key, a click or a touch drops a movement that has not rested yet. A running one is stopped only by an input that
  // scrolls (WebKit would otherwise end somewhere between); after a click or Shift the page still arrives at the step.
  const drop = () => {
    if (direction === null) return;
    window.clearTimeout(timer);
    direction = null;
  };
  const onKey = (event: Event) => {
    drop();
    if (SCROLL_KEYS.test((event as KeyboardEvent).key)) takeOver();
  };
  const onTouch = () => {
    drop();
    takeOver();
  };

  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || !event.deltaY || !window.matchMedia?.(STEPPING).matches) return;
    if (direction === null) moved = false;
    // A wheel does not stop the page's own movement, and WebKit gives such a notch no distance: the page counts as
    // moved, so the step is finished in the new direction.
    if (takeOver()) moved = true;
    direction = event.deltaY > 0 ? 1 : -1;
    wait(rested);
  };
  const onScroll = () => {
    if (direction !== null) {
      moved = true;
      wait(rested);
    } else if (finishing !== null) wait(arrived);
  };

  const listeners = [
    ['wheel', onWheel],
    ['scroll', onScroll],
    ['keydown', onKey],
    ['pointerdown', drop],
    ['touchstart', onTouch],
  ] as [string, EventListener][];
  for (const [type, listener] of listeners) window.addEventListener(type, listener, { passive: true });
  return () => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    window.clearTimeout(timer);
  };
}
