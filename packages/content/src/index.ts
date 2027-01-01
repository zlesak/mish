// Public API of @mish/content (without zod and React): types, the inline-HTML whitelist, search text, outline and the
// chapter check. The schema is @mish/content/schema, the renderer @mish/content/react.
export type * from './types.js';
export { CREDIT_MAX, LICENCES, tidyCredit, type WorkCredit } from './credit.js';
export {
  inlineText,
  MAX_INLINE_DEPTH,
  parseInline,
  plainText,
  sanitizeInline,
  serializeInline,
  type FormatTag,
  type InlineNode,
} from './sanitize/inline.js';
export {
  areaRef,
  checkImageDataUrl,
  IMAGE_TYPES,
  isAllowedImageUrl,
  isExternalHref,
  LINK_BASE,
  MAX_HREF_LENGTH,
  MAX_IMAGE_BYTES,
  safeHref,
  type ImageUrlProblem,
} from './sanitize/url.js';
// The SVG whitelist is server-only (@mish/content/schema); the core keeps only its size limit (DEVCR-M2-11 F7).
export { MAX_SVG_BYTES } from './sanitize/svg-limits.js';
export {
  blockTexts,
  chapterParts,
  extractText,
  foldSearchChar,
  matchesSearch,
  normalizeSearchText,
  normalizeWithMap,
  originalRange,
  searchWords,
  type ChapterPart,
  type NormalizedText,
  type OffsetMap,
} from './text/index.js';
export {
  buildOutline,
  orphanedSubchapterModels,
  type OrphanedSubchapterModel,
  type Outline,
  type OutlineSection,
  type Subchapter,
  type SubchapterModels,
} from './outline/index.js';
export {
  areaExists,
  areaLinks,
  checkChapter,
  hasCheckErrors,
  internalHref,
  internalLinks,
  NON_DESCRIPTIVE_LINK_TEXTS,
  parseInternalHref,
  SEVERITY,
  targetKey,
  type AreaIndex,
  type CheckCode,
  type CheckContext,
  type CheckFinding,
  type CheckSeverity,
  type InternalTarget,
  type InternalTargetKind,
} from './check/index.js';
