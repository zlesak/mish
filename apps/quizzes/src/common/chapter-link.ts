/**
 * Link to a chapter, a page of another remote (the shell mounts chapters at /chapters, apps/shell/src/remotes.ts); the
 * router is shared (MF singleton), so a plain path navigates without a reload.
 */
export const chapterHref = (chapterId: string): string => `/chapters/${encodeURIComponent(chapterId)}`;
