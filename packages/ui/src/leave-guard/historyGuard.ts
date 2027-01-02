import { HISTORY_STEP_EVENT } from './historySteps';

/**
 * Back and Forward for the leave guards. A BrowserRouter has no navigation blocker, so a step to another page is undone
 * before the router sees it: the router numbers its history entries (`history.state.idx`), so `history.go` returns to
 * the form's entry and, when the author leaves, repeats the step, with no entry added or lost. Only where the numbers
 * can't be trusted (an address with a fragment typed by hand) is the form's address written as a new entry where the way
 * back ended, which drops every entry after that one. A step to another document (another site, the sign-in page, a
 * reload) is no `popstate` and gets the browser's own question.
 */
export interface HistoryGuard {
  armed: () => boolean;
  /** `to` = the number of entries to step, or the address when the entry has no number. */
  ask: (to: number | string) => void;
  /** Whether the form stays on screen at this other path (a page of its own over the form): a step there is no leaving. */
  keeps?: (path: string) => boolean;
}

interface Entry {
  idx: number | null;
  path: string;
  url: string;
  state: unknown;
}

const guards = new Set<HistoryGuard>();
/** The entry whose page is on screen. */
let shown: Entry;
/** The step back to `shown` under way. */
interface Back {
  /** The question to ask on arrival; `lost` = the numbers of the step were no good. */
  ask: (lost: boolean) => void;
  /** The entry of the last step: a history that differs without another step was changed by a navigation. */
  seen: string;
  deadline: ReturnType<typeof setTimeout>;
}
/** A step back takes milliseconds; one that has not arrived by now never will. */
const BACK_DEADLINE_MS = 1000;
let back: Back | null = null;
/** Navigations that came on the way back: run before its end, they would be written on another entry. */
let waiting: (() => void)[] = [];
/** The step the author chose to take: no guard asks about it. */
let resuming = false;

function read(): Entry {
  const { pathname, search, hash } = window.location;
  const state = window.history.state as { idx?: number } | null;
  return { idx: state?.idx ?? null, path: pathname, url: `${pathname}${search}${hash}`, state };
}

function entryId(): string {
  const state = window.history.state as { key?: string; idx?: number } | null;
  return `${state?.idx} ${state?.key} ${window.location.href}`;
}

/**
 * The one end of a step back: `arrived` at the form's entry, `lost` (the form's address is written anew) or
 * `overtaken` by a navigation, whose page stays and is not asked about.
 */
function end(how: 'arrived' | 'lost' | 'overtaken'): void {
  if (!back) return;
  const { ask, deadline } = back;
  clearTimeout(deadline);
  back = null;
  if (how === 'lost') window.history.pushState(shown.state, '', shown.url);
  const run = waiting;
  waiting = [];
  run.forEach((navigate) => navigate());
  shown = read();
  // Not before: while a step is under way, a browser may drop the requests of the page (the dialog's code).
  if (how !== 'overtaken') ask(how === 'lost');
  stopWhenIdle();
}

/** A navigation of the router is no step of the history: it shows in the entry only. */
function endIfOvertaken(): void {
  if (back && entryId() !== back.seen) end('overtaken');
}

function onStep(event: Event): void {
  const now = read();
  const steps = now.idx === null || shown.idx === null ? null : now.idx - shown.idx;
  // The guard's step back, or one pressed again before it arrived: the router sees neither.
  if (back) {
    event.preventDefault();
    back.seen = entryId();
    if (steps) window.history.go(-steps);
    // Two entries can share a number, so the address has to be the form's too.
    else end(steps === null || now.path !== shown.path ? 'lost' : 'arrived');
    return;
  }
  const guard = resuming ? undefined : [...guards].find((g) => g.armed());
  resuming = false;
  // Another entry of the same page (a fragment, a query the page writes) is no leaving.
  if (!guard || now.path === shown.path || guard.keeps?.(now.path)) {
    shown = now;
    return;
  }
  event.preventDefault();
  // Chromium, several steps a few milliseconds apart on a long page: the form's entry comes back with the scroll of the
  // entry stepped to. Read here, at the step, the scroll is still the form's (and the reading alone was enough where this
  // was tried; the `scrollTo` below is for where it is not).
  const { scrollX, scrollY } = window;
  back = {
    ask: (lost) => {
      // After the browser's own restoring.
      setTimeout(() => {
        if (window.scrollX !== scrollX || window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY);
      });
      // A save may have ended on the way back: then there is nothing left to ask about.
      if (guard.armed()) guard.ask(lost || !steps ? now.url : steps);
    },
    seen: entryId(),
    deadline: setTimeout(() => end(entryId() === back?.seen ? 'lost' : 'overtaken'), BACK_DEADLINE_MS),
  };
  if (steps) window.history.go(-steps);
  // An entry without a number: there is no counting the way back.
  else end('lost');
}

/**
 * Runs a navigation of the form's page: at once, or, while a step is being undone, once that has ended (a create that
 * ends just then must not give its address to the entry the step went to).
 */
export function whenBack(navigate: () => void): void {
  if (back) {
    waiting.push(navigate);
    return;
  }
  navigate();
  // Its entry is the form's from now on: the page renders it only later, and a step may come first.
  shown = read();
}

/** The page rendered: its entry is the one to return to. */
export function noteEntry(): void {
  if (back) endIfOvertaken();
  else shown = read();
}

export function resumeStep(steps: number): void {
  resuming = true;
  window.history.go(steps);
}

export function watchHistory(guard: HistoryGuard): () => void {
  // A new guard: a chosen step that the browser never made is not waited for.
  resuming = false;
  // Still listening while a step is being undone: the form's entry stays the one noted.
  if (guards.size === 0 && !back) {
    shown = read();
    window.addEventListener(HISTORY_STEP_EVENT, onStep);
  }
  guards.add(guard);
  return () => {
    guards.delete(guard);
    // A form left by a link on the way back: its step will not arrive.
    endIfOvertaken();
    stopWhenIdle();
  };
}

/** Not before the step back has ended: what waits for it still runs (a saved form is no longer guarded). */
function stopWhenIdle(): void {
  if (guards.size === 0 && !back) window.removeEventListener(HISTORY_STEP_EVENT, onStep);
}
