import { useLayoutEffect, useRef, type RefObject } from 'react';
import { MAIN_CONTENT_ID } from './ids';

/** "MISH – Název stránky": the site name always leads, so every tab of the application starts alike and the page follows. */
export const formatDocumentTitle = (title: string, siteName: string): string => `${siteName} – ${title}`;

/**
 * Sent on `<main>` when a page that was covered is the one shown again: by Back to a page that a loading page had hidden
 * (#775). Its effects do not run again for that, so the host takes care of what a new page does by itself (the focus).
 */
export const PAGE_SHOWN_AGAIN_EVENT = 'mish:page-shown-again';

let current: Element | undefined;

/**
 * The page on screen is the first `<main>` of the document that has its title written on it: a loading page stands
 * before the page it covers, and a page that React hides has its title taken away. `data-seen`: it was shown before.
 */
function show(): void {
  const main = document.querySelector<HTMLElement>('main[data-title]');
  if (!main) return;
  const data = main.dataset;
  document.title = data['title']!;
  if (main === current) return;
  current = main;
  if (data['seen']) main.dispatchEvent(new Event(PAGE_SHOWN_AGAIN_EVENT, { bubbles: true }));
  data['seen'] = '1';
}

/**
 * Sets a unique document title for the route (#39: every route has its own <title>) while its page is the one
 * shown. In layout effects: in the very commit that changes what is on screen, so no step of the history comes between
 * a page and its title (#775). Returns the ref of the page's `<main>`.
 */
export function useDocumentTitle(title: string, siteName: string): RefObject<HTMLElement | null> {
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = mainRef.current!;
    element.dataset['title'] = formatDocumentTitle(title, siteName);
    show();
  }, [title, siteName]);
  useLayoutEffect(() => {
    const element = mainRef.current!;
    element.id = MAIN_CONTENT_ID;
    return () => {
      // #823: React keeps a page it hides for a loading page in the document: the id is the shown page's alone.
      element.removeAttribute('id');
      delete element.dataset['title'];
      show();
    };
  }, []);
  return mainRef;
}
