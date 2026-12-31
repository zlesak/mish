import type { MoodleImportSummarySkippedItem } from '@mish/api-client/operations';
import type { TFunction } from '@mish/i18n';

const str = (item: MoodleImportSummarySkippedItem, key: string) => {
  const value = item.params?.[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};
const num = (item: MoodleImportSummarySkippedItem, key: string) => {
  const value = Number(item.params?.[key]);
  return Number.isFinite(value) ? value : 0;
};

/**
 * The teacher's sentence for one thing the import did not take over (MoodleImportSummary.skipped, docs/runbooks
 * local-stack.md lists the codes). Literal keys for check:i18n; an unknown code gets the generic text. Values from the
 * server are data in ICU arguments, never markup.
 */
export function skippedText(t: TFunction<'chapters'>, item: MoodleImportSummarySkippedItem): string {
  const src = str(item, 'src');
  const withSrc = { src, hasSrc: src ? 'yes' : 'no' };
  switch (item.code) {
    case 'MISSING_HTML':
      return t('chapters:import.skipped.MISSING_HTML');
    case 'PAGE_ENCODING':
      return t('chapters:import.skipped.PAGE_ENCODING');
    case 'HTML_TOO_LARGE':
      return t('chapters:import.skipped.HTML_TOO_LARGE', { maxMegabytes: num(item, 'maxMegabytes') });
    case 'HTML_TOO_COMPLEX':
      return t('chapters:import.skipped.HTML_TOO_COMPLEX');
    case 'UNSUPPORTED_ELEMENT':
      return t('chapters:import.skipped.UNSUPPORTED_ELEMENT', { element: str(item, 'element'), ...withSrc });
    case 'MISSING_IMAGE':
      return t('chapters:import.skipped.MISSING_IMAGE');
    case 'EXTERNAL_IMAGE':
      return t('chapters:import.skipped.EXTERNAL_IMAGE', withSrc);
    case 'IMAGE_UNSUPPORTED_TYPE': {
      const type = str(item, 'type');
      return t('chapters:import.skipped.IMAGE_UNSUPPORTED_TYPE', { type, hasType: type ? 'yes' : 'no' });
    }
    case 'IMAGE_TOO_LARGE':
      return t('chapters:import.skipped.IMAGE_TOO_LARGE', { maxMegabytes: num(item, 'maxMegabytes') });
    case 'IMAGE_INVALID':
      return t('chapters:import.skipped.IMAGE_INVALID');
    case 'SVG_SANITIZED':
      return t('chapters:import.skipped.SVG_SANITIZED');
    case 'SVG_REJECTED':
      return t('chapters:import.skipped.SVG_REJECTED');
    case 'ARCHIVE_LINK':
      return t('chapters:import.skipped.ARCHIVE_LINK', { count: num(item, 'count') || 1 });
    case 'IMAGE_IN_INLINE':
      return t('chapters:import.skipped.IMAGE_IN_INLINE');
    case 'TEXT_TRUNCATED':
      return t('chapters:import.skipped.TEXT_TRUNCATED');
    case 'CONTENT_LIMIT':
      return t('chapters:import.skipped.CONTENT_LIMIT', { reason: str(item, 'reason') });
    case 'SUBCHAPTER_LIMIT':
      return t('chapters:import.skipped.SUBCHAPTER_LIMIT');
    case 'MAIN_AREAS_DROPPED':
      return t('chapters:import.skipped.MAIN_AREAS_DROPPED', { count: num(item, 'count') });
    case 'MORE_SKIPPED':
      return t('chapters:import.skipped.MORE_SKIPPED', { count: num(item, 'count') });
    default:
      return t('chapters:import.skipped.other');
  }
}

/** Converted, but the teacher should look: shown apart from what was not converted. */
export const toCheck = (items: readonly MoodleImportSummarySkippedItem[]) =>
  items.filter((item) => item.code === 'PAGE_ENCODING');

/**
 * Items the summary shows as "not converted"; SVG_SANITIZED is converted (cleaned) and {@link toCheck} are converted
 * too, so they are not among them.
 */
export const notConverted = (items: readonly MoodleImportSummarySkippedItem[]) =>
  items.filter((item) => item.code !== 'SVG_SANITIZED' && item.code !== 'PAGE_ENCODING');
