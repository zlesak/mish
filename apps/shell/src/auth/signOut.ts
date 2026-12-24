// "Odhlásit se" (NAV-006, AUTH-027): what the page would lose is asked about before anything is dropped, and a sign-out
// that cannot be completed says so. A module, not a component's state: the header is replaced with every page, and the
// question and "Zkusit znovu" outlive it.
import { findQueuedAnswers, getAuthClient } from '@mish/auth';
import type { TFunction } from '@mish/i18n';
import { closeToast, showToast } from '@mish/ui/toast';

/** The events of `@mish/ui/leave-guard`, written out: importing it would add the leave guard to the first load. */
export const LEAVE_GUARD_CHECK = 'mish:leave-guard-check';
export const SIGN_OUT_CHECK = 'mish:sign-out-check';

interface Loses {
  unsaved: boolean;
  /** A save is on its way: said instead of "unsaved". */
  saving?: boolean;
  attempt?: { unsent: boolean; timed: boolean };
  /** The queue of answers did not tell in time: something may wait there. */
  mayLose?: boolean;
}

export interface Question {
  loses: Loses;
  module: typeof import('@mish/ui/leave-guard');
  /** true = "Odhlásit se", false = "Zůstat". */
  answer(signOut: boolean): void;
}

/**
 * What signing out would end: on this page, and in the queue of answers of an earlier one, which the sign-out deletes.
 * null = nothing, so nobody is asked.
 */
async function whatIsLost(): Promise<Loses | null> {
  // The page is asked at once, as it is at the click.
  const guards: { saving?: boolean } = {};
  const unsaved = !window.dispatchEvent(new CustomEvent(LEAVE_GUARD_CHECK, { cancelable: true, detail: guards }));
  const found: Pick<Loses, 'attempt' | 'mayLose'> = {};
  window.dispatchEvent(new CustomEvent(SIGN_OUT_CHECK, { detail: found }));
  const state = getAuthClient().getState();
  const queued = 'user' in state ? await findQueuedAnswers(state.user.id) : null;
  if (queued === 'unknown') found.mayLose = !found.attempt?.unsent;
  else if (queued) found.attempt = { unsent: true, timed: queued.timed || found.attempt?.timed === true };
  return unsaved || found.attempt || found.mayLose ? { unsaved, ...guards, ...found } : null;
}

/** Whether `now` would lose something that `confirmed` did not name; what was confirmed once is not asked again. */
function isNew(now: Loses, confirmed: Loses): boolean {
  // "May be lost" was confirmed: answers found waiting after all are those.
  const answers = confirmed.mayLose === true || confirmed.attempt?.unsent === true;
  return (
    (now.unsaved && !confirmed.unsaved) ||
    (now.mayLose === true && !answers) ||
    (now.attempt?.unsent === true && !answers) ||
    (now.attempt !== undefined && !confirmed.attempt && !(confirmed.mayLose && now.attempt.unsent))
  );
}

export function questionText(t: TFunction<'shell'>, { unsaved, saving, attempt, mayLose }: Loses): string {
  return [
    unsaved && (saving ? t('shell:account.signOutAsk.saving') : t('shell:account.signOutAsk.unsaved')),
    attempt && t('shell:account.signOutAsk.attempt'),
    attempt?.timed && t('shell:account.signOutAsk.timed'),
    attempt?.unsent && t('shell:account.signOutAsk.unsent'),
    mayLose && t('shell:account.signOutAsk.mayLose'),
    t('shell:account.signOutAsk.tabs'),
  ]
    .filter(Boolean)
    .join(' ');
}

let question: Question | null = null;
/** A sign-out has been on its way for a while: said, so that nobody presses again. */
let slow = false;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

function show(next: Question | null): void {
  question = next;
  changed();
}

/** For SignOutDialog: the open question, and whether a sign-out keeps the person waiting. */
export const signOutState = {
  question: () => question,
  slow: () => slow,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  answer: (signOut: boolean) => {
    const asked = question;
    show(null);
    asked?.answer(signOut);
  },
};

const FAILED = 'sign-out-failed';
/** Quicker than this nothing is said: a normal sign-out leaves the page at once. */
const SLOW_MS = 1_000;
let slowTimer: ReturnType<typeof setTimeout> | undefined;

function waiting(on: boolean): void {
  clearTimeout(slowTimer);
  slowTimer = undefined;
  if (on) {
    slowTimer = setTimeout(() => {
      slow = true;
      changed();
    }, SLOW_MS);
  } else if (slow) {
    slow = false;
    changed();
  }
}

/** A dialog whose code takes longer is given up: every further press would be ignored meanwhile. */
const DIALOG_TIMEOUT_MS = 5_000;

/** The question in the app's dialog; true = "Odhlásit se". */
async function ask(t: TFunction<'shell'>, loses: Loses): Promise<boolean> {
  // A page with something to lose has the leave guard's code already; its dialog copes with its own late parts.
  let module: Question['module'];
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), DIALOG_TIMEOUT_MS);
    });
    module = await Promise.race([import('@mish/ui/leave-guard'), tooLong]).finally(() => clearTimeout(timer));
  } catch (error) {
    // Still asked, by the browser: a dialog that does not arrive must not keep anybody signed in.
    console.error('sign-out dialog failed to load', error);
    return window.confirm(`${t('shell:account.signOutAsk.title')}\n\n${questionText(t, loses)}`);
  }
  return new Promise((answer) => show({ loses, module, answer }));
}

/** An attempt to sign out is running or has succeeded: until it fails or is called off, another press adds nothing. */
let busy = false;

async function signOut(t: TFunction<'shell'>): Promise<boolean> {
  const loses = await whatIsLost();
  if (loses && !(await ask(t, loses))) return false;
  // Not stopped when it works: until the page is gone, it is still signing out.
  waiting(true);
  // Keycloak takes up to seconds and the page stays usable: looked at once more before anything is dropped.
  return getAuthClient().signOut(async () => {
    const now = await whatIsLost();
    if (!now || !isNew(now, loses ?? { unsaved: false })) return true;
    waiting(false);
    const yes = await ask(t, now);
    if (yes) waiting(true);
    return yes;
  });
}

export function requestSignOut(t: TFunction<'shell'>): void {
  if (busy) return;
  busy = true;
  closeToast(FAILED);
  const over = () => {
    busy = false;
    waiting(false);
  };
  signOut(t).then(
    (done) => {
      if (!done) over();
    },
    () => {
      over();
      showToast({
        id: FAILED,
        tone: 'danger',
        title: t('shell:account.signOutFailed'),
        description: t('shell:account.signOutFailedText'),
        action: { label: t('shell:account.signOutRetry'), onPress: () => requestSignOut(t) },
      });
    },
  );
}
