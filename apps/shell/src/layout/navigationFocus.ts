import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { MAIN_CONTENT_ID } from '@mish/ui/page';

/** Element id to focus after the current navigation; null when nothing is pending. */
let pending: string | null = null;

/**
 * After every client-side navigation (a link, react-router's Link or navigate(), Back/Forward), focus moves to the new
 * page as after a page load: to the element of the URL fragment (a footer link to /informace#kontakt), otherwise to
 * the main content (the skip link target). Rendered once next to the routes: its layout effect runs before the new
 * page's effects, so the request is in place when the page mounts. The first render (page load) is left to the browser.
 */
export function NavigationFocusRequest(): null {
  const location = useLocation();
  const firstRef = useRef(true);
  useLayoutEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    pending = location.hash ? decodeURIComponent(location.hash.slice(1)) : MAIN_CONTENT_ID;
  }, [location.key, location.hash]);
  return null;
}

/**
 * Takes the pending focus request when a page is shown. A remote's loading placeholder passes `enabled = false`, so
 * the remote's own page takes it when it appears.
 */
export function useFocusAfterNavigation(enabled: boolean): void {
  const { key } = useLocation();
  useEffect(() => {
    if (!enabled || pending === null) return;
    const target = document.getElementById(pending) ?? document.getElementById(MAIN_CONTENT_ID);
    pending = null;
    if (!target) return;
    if (target.id === MAIN_CONTENT_ID) {
      target.focus();
      return;
    }
    // A section is not focusable by itself; -1 makes it a focus target without adding it to the tab order.
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start' });
  }, [enabled, key]);
}
