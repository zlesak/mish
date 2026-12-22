import { useEffect, useRef, useState } from 'react';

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
 * "Odejít bez uložení?" (NAV-006; boards MStavy2, KStavy, KvizStavy): while a form has unsaved changes or uploads run,
 * leaving asks first. A reload or closing the tab gets the browser's own question (`beforeunload`); a link inside the
 * app (header, footer, breadcrumbs, any `<a>` of this origin) and the form's own Zrušit get the dialog. The shell uses a
 * BrowserRouter, which has no navigation blocker, so links are caught in the capture phase before the router sees them.
 * One copy for the chapter, quiz and model forms; `@mish/ui` does not depend on the router, so the app passes `navigate`.
 */
export function useLeaveGuard(dirty: boolean, navigate: LeaveNavigate) {
  const [pending, setPending] = useState<string | null>(null);
  const dirtyRef = useRef(dirty);
  const navigateRef = useRef(navigate);
  /** Left on purpose (after a save or "Odejít"): a render before the page unmounts must not arm the guard again. */
  const releasedRef = useRef(false);
  /** Where "Uložit jako koncept" takes the user once the save has worked (instead of the entity's page). */
  const afterSaveRef = useRef<string | null>(null);
  /** The editor is still on screen. A save can outlive it: its end must not move the author away (#574). */
  const openRef = useRef(true);
  useEffect(() => {
    // Set in the effect too: StrictMode runs effect, cleanup, effect.
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  useEffect(() => {
    navigateRef.current = navigate;
    dirtyRef.current = dirty && !releasedRef.current;
  });

  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      // Older browsers need a value to show their question.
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
      setPending(`${url.pathname}${url.search}${url.hash}`);
    };
    const check = (event: Event) => {
      if (dirtyRef.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener(LEAVE_GUARD_CHECK_EVENT, check);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener(LEAVE_GUARD_CHECK_EVENT, check);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);

  const go = (to: string, options?: Parameters<LeaveNavigate>[1]) => void navigateRef.current(to, options);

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
    /**
     * "Uložit jako koncept": closes the dialog, runs the save (which ends in `release`), and takes the user where they
     * wanted to go. When the save does not work the user stays and the destination is forgotten.
     */
    saveThenLeave: async (save: () => Promise<unknown>) => {
      afterSaveRef.current = pending;
      setPending(null);
      try {
        await save();
      } finally {
        afterSaveRef.current = null;
      }
    },
    /** Navigation the page starts itself (Zrušit): asks when dirty. */
    go: (to: string) => (dirtyRef.current ? setPending(to) : go(to)),
    /** False once the editor was left: the caller then says in a message what its save did (#574). */
    isOpen: () => openRef.current,
    /**
     * Navigation after a successful save: never asks, and does nothing once the editor was left (#574). `replace` swaps
     * the history entry (a retry page).
     */
    release: (to: string, state?: unknown, replace = false) => {
      if (!openRef.current) return;
      releasedRef.current = true;
      dirtyRef.current = false;
      // A plain successful save goes where the user was heading; a save with something left to do (state) goes to its page.
      const target = state === undefined ? (afterSaveRef.current ?? to) : to;
      go(target, { ...(state === undefined ? {} : { state }), ...(replace ? { replace } : {}) });
    },
  };
}
