/** Target of the skip link; `main` of the page template carries it. */
export const MAIN_CONTENT_ID = 'main-content';

/**
 * The page's one `h1` (#443): a focus target (`tabIndex={-1}`, out of the tab order) for the keyboard after a retry
 * that replaced the whole page or its list (`usePageRetryFocus`). A remote's stand-in page in tests carries it too.
 */
export const PAGE_TITLE_ID = 'page-title';

/**
 * History state of a `navigate` by which the same page goes on under another address (a new item gets its edit
 * address): the shell then leaves the focus and the scroll alone, for that navigation only (not a later Back or Forward).
 * `keepFocus` alone keeps the focus and still starts the new path at the top (the guided tour).
 */
export const SAME_PAGE_STATE = Object.freeze({ keepFocus: true, keepScroll: true });
