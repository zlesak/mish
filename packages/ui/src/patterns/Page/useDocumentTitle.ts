import { useEffect } from 'react';

/** "MISH – Název stránky": the site name always leads, so every tab of the application starts alike and the page follows. */
export const formatDocumentTitle = (title: string, siteName: string): string => `${siteName} – ${title}`;

/** Sets a unique document title for the route (#39: every route has its own <title>). */
export function useDocumentTitle(title: string, siteName: string): void {
  useEffect(() => {
    document.title = formatDocumentTitle(title, siteName);
  }, [title, siteName]);
}
