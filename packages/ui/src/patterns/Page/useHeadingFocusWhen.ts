import { useEffect, useRef } from 'react';
import { MAIN_CONTENT_ID, PAGE_TITLE_ID } from './ids';

/**
 * Puts the focus on the page's h1 the first time `active` turns true for `of`: a page that says its item is not
 * available, which a direct load would leave with the focus on <body> (#756). Once per item (a later read of it turns
 * `active` off and on again), and only from <body> or the main content, never from what the person focused.
 */
export function useHeadingFocusWhen(active: boolean, of?: string): void {
  // null until it happened; `of` may be undefined.
  const doneRef = useRef<string | undefined | null>(null);
  useEffect(() => {
    if (!active || doneRef.current === of) return;
    doneRef.current = of;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused.id !== MAIN_CONTENT_ID) return;
    document.getElementById(PAGE_TITLE_ID)?.focus({ preventScroll: true });
  }, [active, of]);
}
