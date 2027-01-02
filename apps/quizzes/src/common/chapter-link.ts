/**
 * Link to a chapter, a page of another remote (the shell mounts chapters at /chapters, apps/shell/src/remotes.ts); the
 * router is shared (MF singleton), so a plain path navigates without a reload.
 */
export const chapterHref = (chapterId: string, subchapterId?: string): string =>
  `/chapters/${encodeURIComponent(chapterId)}` +
  // The reader's parameter (apps/chapters/src/routes.ts, SUBCHAPTER_PARAM).
  (subchapterId ? `?subchapter=${encodeURIComponent(subchapterId)}` : '');
