import { useEffect } from 'react';

/** "Název stránky – MISH" (design system README): page first, so tabs and screen readers lead with it. */
export const formatDocumentTitle = (title: string, siteName: string): string => `${title} – ${siteName}`;

/** Sets a unique document title for the route (#39: every route has its own <title>). */
export function useDocumentTitle(title: string, siteName: string): void {
  useEffect(() => {
    document.title = formatDocumentTitle(title, siteName);
  }, [title, siteName]);
}
