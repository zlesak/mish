// #386: React Aria's Button announces its pending state (start and end) through the shared live announcer: a
// `<div role="img" aria-labelledby="<button id> [<progress id>]">` in a `role="log"` region at the top of <body>,
// removed only after 7 s. When the button or its progress bar leaves the page sooner – a form replaced after a save,
// a closing dialog, a navigation – the node names nothing: a nameless `img` (axe `role-img-alt`, WCAG 1.1.1/4.1.2).
// The announcement has been made by then, so a node whose name is gone is dropped.

/** Live-announcer nodes that announce by reference (React Aria's `announce({'aria-labelledby'})`). */
const REFERENCE_ANNOUNCEMENTS = '[data-live-announcer] [role="img"][aria-labelledby]';

/**
 * React Aria creates the announcer with the first announcement and adds that one 100 ms later (Safari, see
 * LiveAnnouncer in react-aria); a second sweep after that catches it.
 */
const FIRST_ANNOUNCEMENT_DELAY_MS = 150;

function sweep(): void {
  // The delayed sweep can outlive the page: a test environment torn down within 150 ms of an unmount.
  if (typeof document === 'undefined') return;
  for (const node of document.querySelectorAll(REFERENCE_ANNOUNCEMENTS)) {
    const ids = (node.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
    if (ids.some((id) => !document.getElementById(id))) node.remove();
  }
}

/** Drops announcements whose referenced name is no longer in the page: now and once React Aria's delay has passed. */
export function dropDanglingAnnouncements(): void {
  sweep();
  setTimeout(sweep, FIRST_ANNOUNCEMENT_DELAY_MS);
}
