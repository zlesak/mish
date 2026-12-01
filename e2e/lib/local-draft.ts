// The local draft of the chapter and quiz editors (#67, R57) as the e2e suite sees it: the IndexedDB `mish-drafts`.
import type { Page } from '@playwright/test';

/** The keys stored in `mish-drafts` / `drafts` of the page's origin (empty before the database exists). */
export const draftKeys = (page: Page): Promise<string[]> =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('mish-drafts', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('drafts');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAllKeys();
          request.onsuccess = () => {
            db.close();
            resolve(request.result.map(String));
          };
          request.onerror = () => reject(request.error);
        };
      }),
  );

/** Accepts the browser's own "leave the page?" question of a reload, which `beforeunload` asks for unsaved work. */
export const acceptLeaveQuestion = (page: Page): void => {
  page.on('dialog', (dialog) => void dialog.accept());
};
