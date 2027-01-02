import { useEffect, useRef, useState } from 'react';
import { MAIN_CONTENT_ID } from '../patterns/Page/ids';
import { noteEntry, resumeStep, watchHistory, whenBack } from './historyGuard';
import { useIsOpen } from './useIsOpen';

export type LeaveNavigate = (to: string, options?: { state?: unknown; replace?: boolean }) => void | Promise<void>;

/** Whether `element` is inside an editable area: the nearest `contenteditable` ancestor is not `false`. */
function inEditableArea(element: Element): boolean {
  const host = element.closest('[contenteditable]');
  return host !== null && host.getAttribute('contenteditable') !== 'false';
}

/**
 * Asked on `window` by code that is about to navigate without a link (the shell's guided tour, #456): a cancelable
 * event that every guard with unsaved changes cancels. `!window.dispatchEvent(new Event(LEAVE_GUARD_CHECK_EVENT, {
 * cancelable: true }))` = something unsaved would be lost; the caller then does not navigate.
 */
export const LEAVE_GUARD_CHECK_EVENT = 'mish:leave-guard-check';

/**
 * Asked on `window` by the shell before it signs out: what would end besides unsaved forms, which answer
 * {@link LEAVE_GUARD_CHECK_EVENT}. Whoever holds such a thing writes it into the event's `detail`.
 */
export const SIGN_OUT_CHECK_EVENT = 'mish:sign-out-check';

export interface SignOutCheck {
  /** A quiz attempt that is not submitted: `unsent` = answers the server does not have; `timed` = it has a limit. */
  attempt?: { unsent: boolean; timed: boolean };
}

/**
 * #763: the page of a saved form stays until the code of the next one has arrived; its content takes no press and no
 * key meanwhile, so nothing is sent a second time. Returns what takes that back.
 */
function freezeContent(): () => void {
  const content = document.getElementById(MAIN_CONTENT_ID);
  if (!content) return () => undefined;
  const thaw = () => {
    content.removeAttribute('inert');
    window.removeEventListener('popstate', back);
  };
  // Back before the next page came: the form's page is the one to use again, and `inert` had dropped the focus.
  const back = () => {
    thaw();
    // Later: during the step WebKit still takes the content for inert and ignores `focus()`.
    setTimeout(() => {
      if (document.activeElement === document.body) content.focus({ preventScroll: true });
    });
  };
  content.setAttribute('inert', '');
  window.addEventListener('popstate', back);
  return thaw;
}

/**
 * "Odejít bez uložení?" (NAV-006; boards MStavy2, KStavy, KvizStavy): while a form has unsaved changes or uploads run,
 * leaving asks first. A reload or closing the tab gets the browser's own question (`beforeunload`); a link inside the
 * app (header, footer, breadcrumbs, any `<a>` of this origin), Back and Forward (historyGuard.ts) and the form's own
 * Zrušit get the dialog. The shell uses a BrowserRouter, which has no navigation blocker, so links are caught in the
 * capture phase before the router sees them.
 * One copy for the chapter, quiz and model forms; `@mish/ui` does not depend on the router, so the app passes `navigate`.
 * `sending` = a save is on its way (#715): leaving asks too, until the server has answered. The form words the question
 * for it and offers no save there. `covered` = the form has a dialog of its own open (a conflict, the impact): the
 * question gives way, two never stand over each other. `keeps` = other paths at which the form stays on screen.
 */
export function useLeaveGuard(
  dirty: boolean,
  navigate: LeaveNavigate,
  sending = false,
  covered = false,
  keeps?: (path: string) => boolean,
) {
  const armed = dirty || sending;
  const keepsRef = useRef(keeps);
  /** An address, or a number of history entries (Back, Forward). */
  const [pending, setPending] = useState<string | number | null>(null);
  const dirtyRef = useRef(armed);
  const pendingRef = useRef(pending);
  /** The save ended well and the form stays: an open question goes on to where the author wanted. */
  const savedRef = useRef(false);
  const navigateRef = useRef(navigate);
  const sendingRef = useRef(sending);
  /** Left on purpose (after a save or "Odejít"): a render before the page unmounts must not arm the guard again. */
  const releasedRef = useRef(false);
  /** Where "Uložit koncept" takes the user once the save has worked (instead of the entity's page). */
  const afterSaveRef = useRef<string | number | null>(null);
  /** The latest "save and leave": an earlier one that ends meanwhile must not forget its destination (#881). */
  const savingLeaveRef = useRef(0);
  /** The editor is still on screen. A save can outlive it: its end must not move the author away (#574). */
  const isOpen = useIsOpen();
  /** Gives the content of a saved form back, once the form is gone. */
  const thawRef = useRef<() => void>(undefined);
  useEffect(() => () => thawRef.current?.(), []);
  useEffect(() => {
    navigateRef.current = navigate;
    keepsRef.current = keeps;
    dirtyRef.current = armed && !releasedRef.current;
    sendingRef.current = sending;
    pendingRef.current = pending;
    noteEntry();
  });

  useEffect(() => {
    if (!armed) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      // Older browsers need a value to show their question.
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- the only way those browsers ask
      event.returnValue = '';
    };
    const click = (event: MouseEvent) => {
      if (!dirtyRef.current || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // a new tab or window
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return;
      // A link inside an editable area (the chapter editor's text) is content being edited: a click places the caret,
      // the browser does not follow it, so it is no leaving.
      if (inEditableArea(link)) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      event.preventDefault();
      event.stopPropagation();
      // In a menu (the account menu) the press that would close it ends here: Escape closes it, and the focus goes to
      // its button, where "Zůstat" then returns it.
      if (link.closest('[role="menu"]'))
        link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      // Safari does not focus what is pressed: without this "Zůstat" would return the keyboard to the page.
      else link.focus();
      setPending(`${url.pathname}${url.search}${url.hash}`);
    };
    const check = (event: Event) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      // Who asks may word its question for a save.
      const detail = (event as Partial<CustomEvent<{ saving?: boolean } | null>>).detail;
      if (detail && sendingRef.current) detail.saving = true;
    };
    const unwatch = watchHistory({
      armed: () => dirtyRef.current,
      ask: setPending,
      keeps: (path) => keepsRef.current?.(path) === true,
    });
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener(LEAVE_GUARD_CHECK_EVENT, check);
    document.addEventListener('click', click, true);
    return () => {
      unwatch();
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener(LEAVE_GUARD_CHECK_EVENT, check);
      document.removeEventListener('click', click, true);
    };
  }, [armed]);

  const go = (to: string | number, options?: Parameters<LeaveNavigate>[1]) =>
    whenBack(() => {
      // Held back by a step, it may find the form gone.
      if (!isOpen()) return;
      if (typeof to === 'number') resumeStep(to);
      else void navigateRef.current(to, options);
    });

  // The save is over. With nothing left unsaved there is nothing to ask about.
  useEffect(() => {
    if (sending) return;
    const saved = savedRef.current;
    savedRef.current = false;
    if (pending === null || dirty) return;
    if (saved) {
      releasedRef.current = true;
      dirtyRef.current = false;
    }
    // At once, unless a Back is being undone just now.
    whenBack(() => {
      setPending(null);
      if (!saved) return;
      if (typeof pending === 'number') resumeStep(pending);
      else void navigateRef.current(pending);
    });
  }, [sending, dirty, pending]);

  useEffect(() => {
    if (covered) whenBack(() => setPending(null));
  }, [covered]);

  return {
    /** Where the user wanted to go; the dialog is open while set. */
    pending,
    stay: () => setPending(null),
    leave: () => {
      const to = pending;
      releasedRef.current = true;
      dirtyRef.current = false;
      setPending(null);
      if (to !== null) go(to);
    },
    /** A save that keeps the form on screen ended well (`release` is for the one that leaves it). */
    saved: () => {
      savedRef.current = true;
    },
    /** The form goes on under another address (a new entity's edit page). */
    replace: (to: string, state?: unknown) => go(to, { replace: true, state }),
    /**
     * "Uložit koncept": closes the dialog, runs the save (which ends in `release`), and takes the user where they
     * wanted to go. When the save does not work the user stays and the destination is forgotten.
     */
    saveThenLeave: async (save: () => Promise<unknown>) => {
      const call = ++savingLeaveRef.current;
      afterSaveRef.current = pending;
      setPending(null);
      try {
        await save();
      } finally {
        if (call === savingLeaveRef.current) afterSaveRef.current = null;
      }
    },
    /** True while the save that the question "save and leave" started runs: it leaves, also where a save would stay. */
    isLeaving: () => afterSaveRef.current !== null,
    /** Navigation the page starts itself (Zrušit): asks when dirty. */
    go: (to: string) => (dirtyRef.current ? setPending(to) : go(to)),
    /** False once the editor was left: the caller then says in a message what its save did (#574). */
    isOpen,
    /**
     * Navigation after a successful save: never asks, and does nothing once the editor was left (#574). `replace` swaps
     * the history entry (a retry page).
     */
    release: (to: string, state?: unknown, replace = false) => {
      if (!isOpen()) return;
      // #715: a question still open was about leaving: the author gets there.
      // A later question's target wins over the one "save and leave" was pressed for.
      afterSaveRef.current = pendingRef.current ?? afterSaveRef.current;
      setPending(null);
      releasedRef.current = true;
      dirtyRef.current = false;
      // A plain successful save goes where the user was heading; a save with something left to do (state) goes to its page.
      const target = state === undefined ? (afterSaveRef.current ?? to) : to;
      // Not for an address of this page itself: the form may stay under it.
      if (typeof target === 'number' || new URL(target, window.location.href).pathname !== window.location.pathname) {
        thawRef.current?.();
        thawRef.current = freezeContent();
      }
      // `savedAt` (#716): when the page it goes to does not load, the message there still says that the save worked.
      go(target, { state: { ...(state as object | undefined), savedAt: Date.now() }, ...(replace ? { replace } : {}) });
    },
  };
}
