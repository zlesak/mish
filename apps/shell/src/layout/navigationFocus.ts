import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { MAIN_CONTENT_ID } from '@mish/ui/page';

/** Element id to focus after the current navigation; null when nothing is pending. */
let pending: string | null = null;

/**
 * After a client-side navigation to another page (a link, react-router's Link or navigate(), Back/Forward), focus
 * moves to the new page as after a page load: to the element of the URL fragment (a footer link to
 * /informace#kontakt), otherwise to the main content (the skip link target). Rendered once next to the routes: its
 * layout effect runs before the new page's effects, so the request is in place when the page mounts. The first render
 * (page load) is left to the browser.
 *
 * #253: a navigation is a new path, or any navigation that carries a fragment (a footer link, the chapter reader's
 * `?podkapitola=…#text-kapitoly`, whose path and fragment stay the same from step to step). A listing keeps its
 * search, filters, sorting and page in the query without a fragment (`?hledat=…`), and every key typed into its search
 * box writes the URL: such a query-only change (also Back/Forward between two filters) never takes the focus away.
 */
export function NavigationFocusRequest(): null {
  const { pathname, hash, key } = useLocation();
  const previousRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const previous = previousRef.current;
    previousRef.current = pathname;
    // The first render (page load) is left to the browser.
    if (previous === null) return;
    if (pathname === previous && !hash) return;
    pending = hash ? decodeURIComponent(hash.slice(1)) : MAIN_CONTENT_ID;
  }, [pathname, hash, key]);
  return null;
}

/**
 * Takes the pending focus request when a page is shown. A remote's loading placeholder passes `enabled = false`, so
 * the remote's own page takes it when it appears.
 */
export function useFocusAfterNavigation(enabled: boolean): void {
  // Every navigation re-checks; only one NavigationFocusRequest accepted (a new path or a fragment) left a request.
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
