import { PAGE_TITLE_ID } from '../../patterns/Page/ids';
import { useRetryFocus, type RetryFocus } from './useRetryFocus';

/** The page's `h1` (the shell's page template gives it `PAGE_TITLE_ID` and `tabIndex={-1}`), found when it is focused. */
const pageTitle = () => document.getElementById(PAGE_TITLE_ID);

/**
 * `useRetryFocus` for a retry whose error stands in for the whole page or its whole list (#443, WCAG 2.4.3): after a
 * pressed "Zkusit znovu" whose refetch brought the data, the keyboard goes to the page's `h1`, read as the page's name
 * (a list page's `h1` names its list); after one that failed again, to the new button (`retryId`). Same rules as
 * `useRetryFocus`: nothing moves while pending, only for a press made with the focus on the button, only while the
 * focus is lost (on `<body>`), never for a recovery nobody pressed for.
 *
 * `shown`: the page (or list) with the data is rendered, its `h1` included; `failed`: its error is, with the retry or
 * without it. A retry that failed into an error without a retry button (the page is gone: not found, no access) sends
 * the keyboard to the page's `h1` too (`fallbackToTarget`), so `failed` must cover those states as well.
 */
export function usePageRetryFocus(shown: boolean, failed: boolean): RetryFocus {
  return useRetryFocus(shown, failed, pageTitle, { fallbackToTarget: true });
}
