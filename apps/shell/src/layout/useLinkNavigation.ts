import { useEffect } from 'react';
import type { NavigateFunction } from 'react-router';

/** True when a click on `anchor` should become a client-side navigation instead of a page load. */
export function isClientNavigation(event: MouseEvent, anchor: HTMLAnchorElement, origin: string): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return false;
  const url = new URL(anchor.href, origin);
  if (url.origin !== origin) return false;
  // Same page with only a fragment (skip link): leave it to the browser.
  return !(url.hash && url.pathname === window.location.pathname && url.search === window.location.search);
}

/**
 * @mish/ui renders plain `<a href>` (header, footer, menu items), and remotes may too. One listener turns clicks on
 * same-origin links into router navigations, so the shell stays loaded and the URL stays the single source of the
 * route (DS-02). Links that handle the click themselves (react-router `Link`) are left alone.
 */
export function useLinkNavigation(navigate: NavigateFunction): void {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (!isClientNavigation(event, anchor, window.location.origin)) return;
      event.preventDefault();
      const url = new URL(anchor.href);
      void navigate(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [navigate]);
}
