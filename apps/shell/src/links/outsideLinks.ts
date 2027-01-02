// NAV-031: one listener for every link of the page, also those of the remotes and of a chapter's text. It runs first
// (the window, capture phase), takes the click of a link to another site from the browser and keeps it for the
// question (OutsideLinkGuard). The link stays a real link: the context menu is the browser's.

export interface OutsideLink {
  url: URL;
  /** Where the focus returns. */
  anchor: HTMLElement;
}

let current: OutsideLink | null = null;
const listeners = new Set<() => void>();
const tell = (link: OutsideLink | null) => {
  current = link;
  for (const listener of listeners) listener();
};

export const outsideLinks = {
  link: () => current,
  clear: () => tell(null),
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

const XLINK = 'http://www.w3.org/1999/xlink';

/** `a[href]`, `area[href]` and the SVG link that names its address the older way (`xlink:href`). */
const isLink = (node: EventTarget): node is Element =>
  node instanceof Element &&
  (node.matches('a[href], area[href]') || (node.localName === 'a' && node.hasAttributeNS(XLINK, 'href')));

/** An http(s) address of another origin that this link leads to, or null. */
function leadsOut(anchor: Element): URL | null {
  let url: URL;
  try {
    url = new URL(anchor.getAttribute('href') ?? anchor.getAttributeNS(XLINK, 'href')!, anchor.baseURI);
  } catch {
    return null;
  }
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  return web && url.origin !== window.location.origin ? url : null;
}

function catchLink(event: MouseEvent) {
  // The primary button, however held or pressed (Enter, a tap), and the middle one.
  if (event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
  const anchor = event.composedPath().find(isLink);
  if (!anchor) return;
  // A link in edited text is not followed by the browser (the click places the caret).
  const editable = anchor.closest('[contenteditable]');
  if (editable !== null && editable.getAttribute('contenteditable') !== 'false') return;
  const url = leadsOut(anchor);
  if (!url) return;
  event.preventDefault();
  tell({ url, anchor: anchor as HTMLElement });
}

/**
 * Once for the page, at start-up. Until the scripts run, a link of the pre-rendered markup is the browser's own (the
 * faculty logos open a new window by their `target`).
 */
export function watchOutsideLinks(): void {
  window.addEventListener('click', catchLink, true);
  window.addEventListener('auxclick', catchLink, true);
}
