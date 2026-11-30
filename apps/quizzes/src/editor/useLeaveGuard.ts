import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

/**
 * "Odejít bez uložení?" (board KvizStavy; the same guard as the chapter and models forms): while the form has unsaved changes or uploads run, leaving asks first. A
 * reload or closing the tab gets the browser's own question (`beforeunload`); a link inside the app (header, footer,
 * breadcrumbs, any `<a>` of this origin) and the form's own Zrušit get the dialog. The shell uses a BrowserRouter,
 * which has no navigation blocker, so links are caught in the capture phase before the router sees them.
 */
export function useLeaveGuard(dirty: boolean) {
  const navigate = useNavigate();
  const [pending, setPending] = useState<string | null>(null);
  const dirtyRef = useRef(dirty);
  /** Left on purpose (after a save or "Odejít"): a render before the page unmounts must not arm the guard again. */
  const releasedRef = useRef(false);
  useEffect(() => {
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
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      event.preventDefault();
      event.stopPropagation();
      setPending(`${url.pathname}${url.search}${url.hash}`);
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);

  return {
    /** Where the user wanted to go; the dialog is open while set. */
    pending,
    stay: () => setPending(null),
    leave: () => {
      const to = pending;
      releasedRef.current = true;
      dirtyRef.current = false;
      setPending(null);
      if (to !== null) void navigate(to);
    },
    /** Navigation the page starts itself (Zrušit): asks when dirty. */
    go: (to: string) => (dirtyRef.current ? setPending(to) : void navigate(to)),
    /** Navigation after a successful save: never asks. */
    release: (to: string, state?: unknown, replace = false) => {
      releasedRef.current = true;
      dirtyRef.current = false;
      void navigate(to, { ...(state === undefined ? {} : { state }), replace });
    },
  };
}
