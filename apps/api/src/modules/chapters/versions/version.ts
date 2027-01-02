import { z } from 'zod';
import type { ChapterContent, MainArea } from '@mish/content';
import type { DiffSummary } from '@mish/content/compare';
import type { ChapterDocument, SubchapterModel } from '../chapter';
import { cleanName } from '../../users';

/**
 * The version history of a chapter (PV-13, #54, ADR 0009 R92, CH-042…045). One document per earlier state of a
 * chapter's content: what the chapter was (name, content) at `version` before a later save replaced it. Collection
 * name = module prefix (AR-02). `_id` = `<chapterId>:<version>` (one state per version; versions only grow).
 */
export const CHAPTER_VERSIONS_COLLECTION = 'chapters_versions';

/** CH-042: at most the 20 newest versions without a name per chapter. */
export const MAX_CHAPTER_VERSIONS = 20;
/** CH-042: such a version is kept at most 180 days from the save that replaced it (TTL index on `expireAt`). */
export const VERSION_TTL_MS = 180 * 24 * 60 * 60_000;
/** CH-080: at most this many named states per chapter, the current one included; they are not removed by themselves. */
export const MAX_NAMED_VERSIONS = 10;
export const MAX_VERSION_LABEL_LENGTH = 80;

/** What the history says about a state of the content without reading the content. */
export interface VersionFacts {
  /** The chapter's `version` while it had this state. */
  version: number;
  name: string;
  /** Who saved this state and when (the save that created it). */
  savedBy: string;
  savedAt: Date;
  /** CH-079: what that save changed; null for the first one and where it was not counted. */
  changes: DiffSummary | null;
  /** CH-080: the name a teacher gave this state, null = none. */
  label: string | null;
}

export interface ChapterVersionDocument extends VersionFacts {
  _id: string;
  chapterId: string;
  /** Everything else the chapter keeps with its content. */
  description: string | null;
  content: ChapterContent;
  mainModelId: string;
  subchapterModels: SubchapterModel[];
  mainAreas: MainArea[];
  /** The images of `content` (CH-045: the image cleanup counts them as used while the version lives). */
  imageIds: string[];
  /** When a later save replaced this state; the 180 days count from here. */
  replacedAt: Date;
  /** TTL: when the version disappears; null while it has a name (CH-080). */
  expireAt: Date | null;
}

export const versionId = (chapterId: string, version: number): string => `${chapterId}:${version}`;

/** The chapter's current state as the history sees it. */
export function currentFacts(chapter: ChapterDocument): VersionFacts {
  return {
    version: chapter.version,
    name: chapter.name,
    // A chapter saved before PV-13 has no record of its last saver (D8: none exists; a fallback, not a migration).
    savedBy: chapter.savedBy ?? chapter.creatorId,
    savedAt: chapter.savedAt ?? chapter.updated,
    changes: chapter.savedChanges ?? null,
    label: chapter.savedLabel ?? null,
  };
}

/** chapter.yaml `ChapterVersionSummary`. */
export interface ChapterVersionSummaryView {
  readonly version: number;
  readonly savedAt: string;
  readonly savedBy: { readonly id: string; readonly name: string | null };
  readonly name: string;
  readonly label: string | null;
  readonly changes: DiffSummary | null;
}

/** chapter.yaml `ChapterVersion`. */
export interface ChapterVersionView extends ChapterVersionSummaryView {
  readonly description: string | null;
  readonly content: ChapterContent;
  readonly mainModelId: string;
  readonly subchapterModels: readonly SubchapterModel[];
  readonly mainAreas: readonly MainArea[];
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

/** setChapterVersionLabel: the name is cleaned as display names are, then 1–80 characters; null takes it away. */
export const versionLabelSchema = z.object({
  label: z
    .string()
    .transform((value) => cleanName(value) ?? '')
    .pipe(z.string().min(1).max(MAX_VERSION_LABEL_LENGTH))
    .nullable(),
});
export type VersionLabelInput = z.output<typeof versionLabelSchema>;

/** restoreChapterVersion: `?version=` the current version the user saw (F18). */
export const restoreQuerySchema = z.object({ version: versionNumber });
