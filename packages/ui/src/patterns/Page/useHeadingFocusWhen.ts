import { useEffect } from 'react';
import { PAGE_TITLE_ID } from './ids';

/**
 * Puts the focus on the page's h1 once `active` turns true, and again for another `of`: a page that says its item is not
 * available, which a direct load would leave with the focus on <body> (#756). Never out of an open dialog.
 */
export function useHeadingFocusWhen(active: boolean, of?: string): void {
  useEffect(() => {
    if (!active || document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return;
    document.getElementById(PAGE_TITLE_ID)?.focus({ preventScroll: true });
  }, [active, of]);
}
