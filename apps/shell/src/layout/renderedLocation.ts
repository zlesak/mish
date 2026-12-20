import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router';

/** Attribute on `<html>` with the location the shell's routes last committed (pathname + search). */
export const RENDERED_LOCATION_ATTRIBUTE = 'data-rendered-location';

/**
 * Writes the committed location on `<html>` (#483). The router updates the location in a transition: the address bar
 * changes at once, the old page stays on screen until the new one is ready, so "the URL changed" does not mean "the
 * page did". This attribute changes in the same commit as the page, which is what the e2e suite's `settle()` waits
 * for before it looks at the page. An attribute on `<html>`, not an element: nothing for assistive technology, no
 * layout, nothing in the prerendered landing page (a layout effect does not run there).
 */
export function useRenderedLocation(): void {
  const { pathname, search } = useLocation();
  useLayoutEffect(() => {
    document.documentElement.setAttribute(RENDERED_LOCATION_ATTRIBUTE, `${pathname}${search}`);
  }, [pathname, search]);
}
