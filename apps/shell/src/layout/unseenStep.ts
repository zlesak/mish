import { useEffect } from 'react';
import { useLocation } from 'react-router';

/*
 * #823: React renders a `popstate` step at once, so Back or Forward to a page whose code is not here took the page away
 * for a skeleton, with the old title and a second <main> beside the hidden one. A step to a page not shown in this
 * document yet is therefore given to the router a moment later, outside the event: it then goes like a click on a link.
 * A step to a page already shown is left as it is, so the browser brings back its place in that page.
 */

const seen = new Set<string>();
/** The page of one record stands for its kind: the code is the same, and a segment with a digit is an id. */
const kindOf = (path: string) => path.replace(/\/[^/]*\d[^/]*/g, '/:id');

/** Rendered inside the routes' boundary: its effect runs once the page's code has come. */
export function SeenPage(): null {
  const { pathname } = useLocation();
  useEffect(() => {
    seen.add(kindOf(pathname));
  }, [pathname]);
  return null;
}

/** Called once, after `watchHistorySteps` (a leave guard is asked first) and before the router mounts. */
export function holdUnseenSteps(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const step = (event: PopStateEvent) => {
    // Not one of the browser's: the step sent again below.
    if (!event.isTrusted) return;
    clearTimeout(timer);
    if (seen.has(kindOf(window.location.pathname))) return;
    event.stopImmediatePropagation();
    // The browser has not moved to the place of the entry yet: it would move the page still shown.
    const { scrollX, scrollY } = window;
    timer = setTimeout(() => {
      if (window.scrollX !== scrollX || window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY);
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    });
  };
  window.addEventListener('popstate', step);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('popstate', step);
  };
}
