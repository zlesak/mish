import { z } from 'zod';
import type { ChapterContent } from '@mish/content';

/**
 * The version history of a chapter (PV-13, #54, ADR 0009 R92, CH-042…045). One document per earlier state of a
 * chapter's content: what the chapter was (name, content) at `version` before a later save replaced it. Collection
 * name = module prefix (AR-02). `_id` = `<chapterId>:<version>` (one state per version; versions only grow).
 */
export const CHAPTER_VERSIONS_COLLECTION = 'chapters_versions';

/** CH-042: at most the 20 newest versions per chapter. */
export const MAX_CHAPTER_VERSIONS = 20;
/** CH-042: a version is kept at most 180 days from the save that replaced it (TTL index on `expireAt`). */
export const VERSION_TTL_MS = 180 * 24 * 60 * 60_000;

export interface ChapterVersionDocument {
  _id: string;
  chapterId: string;
  /** The chapter's `version` while it had this state. */
  version: number;
  name: string;
  content: ChapterContent;
  /** The images of `content` (CH-045: the image cleanup counts them as used while the version lives). */
  imageIds: string[];
  /** Who saved this state and when (the save that created it). */
  savedBy: string;
  savedAt: Date;
  /** TTL: when the version disappears (180 days after it was replaced). */
  expireAt: Date;
}

export const versionId = (chapterId: string, version: number): string => `${chapterId}:${version}`;

/** chapter.yaml `ChapterVersionSummary`. */
export interface ChapterVersionSummaryView {
  readonly version: number;
  readonly savedAt: string;
  readonly savedBy: { readonly id: string; readonly name: string | null };
  readonly name: string;
}

/** chapter.yaml `ChapterVersion`. */
export interface ChapterVersionView extends ChapterVersionSummaryView {
  readonly content: ChapterContent;
}

/** The image ids an (already stored, so resolved) content uses. */
export function contentImageIds(content: ChapterContent): string[] {
  const ids = new Set<string>();
  for (const block of content.blocks) {
    if (block.type !== 'image') continue;
    const file = block.data.file as { imageId?: unknown };
    if (typeof file.imageId === 'string') ids.add(file.imageId);
  }
  return [...ids];
}

// ---------------------------------------------------------------------------------------------------------- inputs

const versionNumber = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** Path parameter `versionNumber` (chapter.yaml ChapterVersionNumber). */
export const versionNumberSchema = versionNumber;

/** listChapterVersions: Page and Size of common.yaml. */
export const versionListQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
});

/** restoreChapterVersion: `?version=` the current version the user saw (F18). */
export const restoreQuerySchema = z.object({ version: versionNumber });
