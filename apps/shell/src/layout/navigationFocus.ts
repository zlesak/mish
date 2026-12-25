import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { MAIN_CONTENT_ID, PAGE_SHOWN_AGAIN_EVENT, PAGE_TITLE_ID, type SAME_PAGE_STATE } from '@mish/ui/page';
import { takeRetryMark } from '../errors/retry';

/**
 * Navigation state of a navigation that must not move the focus (#456: the guided tour walks the pages while the focus
 * stays in its step): `navigate(path, { state: KEEP_FOCUS })`. Only that navigation keeps the focus: the state stays in
 * the history entry, and Back or Forward onto it later (a POP) moves the focus to the page as any other.
 */
export const KEEP_FOCUS = Object.freeze({ keepFocus: true });

/** Element id to focus after the current navigation; null when nothing is pending. */
let pending: string | null = null;
/** #249: the pending navigation stays on the same page (only the query or the fragment changed). */
let samePage = false;
/**
 * #385: the request a page took, kept while its element has the focus. A remote's page with its own loading state
 * (a skeleton in one component, the loaded page in another) remounts together with <main id="main-content">: the
 * focused element leaves the document and the focus drops to <body>. The page that replaces it takes the same request
 * again, focus only: no second scroll (a fragment missing from the loading page is scrolled to once, when it appears).
 * Cleared by the next navigation, when the routes unmount, and by any `focusin`
 * elsewhere (Tab, a focusable control clicked, a dialog). The rule is "the element the navigation focused was removed
 * and the focus is on <body>": focus that left for <body> without a `focusin` (a click on plain text, Safari's
 * unfocused buttons, blur()) keeps the request, so a later remount of the whole page puts it on the main content again.
 */
let handed: {
  id: string;
  element: HTMLElement;
  /** The requested element itself has had the focus (and was scrolled to) since the navigation. */
  shown: boolean;
} | null = null;

/** The element id an address names; a broken one (`#%`) is taken as it is and must not end the page (#847). */
function fragmentId(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return hash.slice(1);
  }
}

/** The focus moved away from the element the navigation focused: a later remount does not bring it back. */
function onFocusIn(event: FocusEvent): void {
  if (handed && event.target !== handed.element) release();
}

function release(): void {
  handed = null;
  document.removeEventListener('focusin', onFocusIn);
}

function hold(id: string, element: HTMLElement, shown: boolean): void {
  if (!handed) document.addEventListener('focusin', onFocusIn);
  handed = { id, element, shown };
}

/** The focused element of the last request was removed with its page and nothing else took the focus. */
function lostWithRemount(): boolean {
  if (!handed || handed.element.isConnected) return false;
  const active = document.activeElement;
  return active === null || active === document.body;
}

/**
 * Puts the keyboard on the content of the page shown, without scrolling (#661: "Rozumím" is gone with its bar). On a
 * page of an error that is its heading (#667). On a loading page the focus is held like the one of a navigation, so the
 * page that replaces it gets it (#756).
 */
export function focusContent(): void {
  const heading = document.querySelector('[data-error-view]') && document.getElementById(PAGE_TITLE_ID);
  const target = heading || document.getElementById(MAIN_CONTENT_ID);
  if (!target) return;
  target.focus({ preventScroll: true });
  if (target.id === MAIN_CONTENT_ID) hold(MAIN_CONTENT_ID, target, true);
}

/**
 * After a client-side navigation to another page (a link, react-router's Link or navigate(), Back/Forward), focus
 * moves to the new page as after a page load: to the element of the URL fragment (a footer link to
 * /info#contact), otherwise to the main content (the skip link target). Rendered once next to the routes: its
 * layout effect runs before the new page's effects, so the request is in place when the page mounts. The first render
 * (page load) is left to the browser.
 *
 * #253: a navigation is a new path, or any navigation that carries a fragment (a footer link, the chapter reader's
 * `?subchapter=…#chapter-text`, whose path and fragment stay the same from step to step). A listing keeps its
 * search, filters, sorting and page in the query without a fragment (`?q=…`), and every key typed into its search
 * box writes the URL: such a query-only change (also Back/Forward between two filters) never takes the focus away.
 */
export function NavigationFocusRequest(): null {
  const location = useLocation();
  const navigationType = useNavigationType();
  const firstRef = useRef(true);
  const pathRef = useRef(location.pathname);
  useLayoutEffect(() => {
    const previous = pathRef.current;
    pathRef.current = location.pathname;
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    // #253: a query-only change on the same page (search, filters) never moves the focus.
    if (previous === location.pathname && !location.hash) return;
    release();
    // #456: a navigation by the guided tour keeps the focus in the tour's step (it announces the step); the new page
    // still starts at the top.
    // #590: a form that goes on under another address keeps its scroll as well.
    const kept = navigationType !== 'POP' ? (location.state as Partial<typeof SAME_PAGE_STATE> | null) : null;
    if (kept?.keepFocus) {
      pending = null;
      if (previous !== location.pathname && !kept.keepScroll) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      return;
    }
    pending = location.hash ? fragmentId(location.hash) : MAIN_CONTENT_ID;
    samePage = previous === location.pathname;
  }, [location.key, location.hash, location.pathname, location.state, navigationType]);
  // #667: a page reloaded by "Zkusit znovu" gives its content the focus, like a page reached by a navigation.
  const retriedRef = useRef<boolean | null>(null);
  // #775: a page that a loading page had covered is shown again with no effect of its own run: it gets the focus here.
  // The event also comes for a page that is about to leave: when the next page of a slow step arrives, the loading page
  // goes a moment before the page under it. So it is looked at after the commit: only the page then shown counts.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = ({ target }: Event) => {
      clearTimeout(timer);
      // After the commit and its effects, which serve a page that takes the request itself.
      timer = setTimeout(() => {
        if (!(target as Element).isConnected) return;
        // Nothing of this navigation is to be taken by a later change of the query (the typing of a search).
        pending = null;
        if (document.activeElement === document.body) focusContent();
      });
    };
    document.addEventListener(PAGE_SHOWN_AGAIN_EVENT, again);
    return () => {
      clearTimeout(timer);
      document.removeEventListener(PAGE_SHOWN_AGAIN_EVENT, again);
    };
  }, []);
  // Nothing outlives the routes (a remounted app, a test): no request and no listener is left behind.
  useEffect(() => {
    retriedRef.current ??= takeRetryMark();
    if (retriedRef.current) {
      pending = MAIN_CONTENT_ID;
      samePage = false;
    }
    return () => {
      release();
      pending = null;
    };
  }, []);
  return null;
}

/**
 * Takes the pending focus request when a page is shown. A remote's loading placeholder passes `enabled = false`, so
 * the remote's own page takes it when it appears. A remote's own loading page does take it (it is a page, with the
 * main content), and #385: when the loaded page replaces it and the focus was lost with the old one, the new page
 * takes the same request again.
 */
export function useFocusAfterNavigation(enabled: boolean): void {
  // Every navigation re-checks; only one NavigationFocusRequest accepted (a new path or a fragment) left a request.
  const { key } = useLocation();
  useEffect(() => {
    if (!enabled) return;
    // #385: the page that replaced the one holding the focus; it was brought to the top when the request was first taken.
    const again = pending === null && lostWithRemount();
    // The requested element itself was focused (and scrolled to) before: this time it only gets the focus back. A
    // fragment that did not exist on the loading page (the main content stood in) is scrolled to now, the first time.
    const shown = again && handed!.shown;
    if (again) pending = handed!.id;
    if (pending === null) return;
    const requested = pending;
    const target = document.getElementById(requested) ?? document.getElementById(MAIN_CONTENT_ID);
    pending = null;
    if (!target) {
      release();
      return;
    }
    hold(requested, target, shown || target.id === requested);
    if (target.id === MAIN_CONTENT_ID) {
      // A new page starts at the top, header and menu in view: focusing <main> would scroll it up under the header
      // (it starts below it) and a page reached from a scrolled one would keep that scroll. A query-only change on the
      // same page never gets here with this target, so nothing the user scrolled to is moved.
      target.focus({ preventScroll: true });
      if (!samePage && !again) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      return;
    }
    // A section is not focusable by itself; -1 makes it a focus target without adding it to the tab order.
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    // #249: on the same page, a target already on screen (the reader's next subchapter heading under its progress bar)
    // is not scrolled to: the page stays where the user clicked. A new page, or a target out of view, is brought to the
    // top as before (a footer link to /info#contact).
    if (!shown && !(samePage && onScreen(target))) target.scrollIntoView({ block: 'start' });
  }, [enabled, key]);
}

/** The element is entirely inside the viewport (its top and bottom edge visible). */
function onScreen(element: HTMLElement): boolean {
  const { top, bottom } = element.getBoundingClientRect();
  return top >= 0 && bottom <= window.innerHeight;
}
