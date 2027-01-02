import type { TFunction } from '@mish/i18n';
import type { EditorFinding } from './findings';

/** Names of models by id, for findings that name a model. */
export type ModelNames = (modelId: string) => string;

const text = (finding: EditorFinding, key: string) => String(finding.params?.[key] ?? '');

/** The name of an area of a model, when a finding names one that still exists. */
export type AreaNames = (modelId: string, textureId: string, areaId: string) => string;

/**
 * The teacher's sentence for an editor finding or a field error of the API (FE-06: texts from the catalogue, literal
 * keys for check:i18n). A code this UI does not know yet falls back to the generic "block cannot be saved".
 */
export function findingText(
  t: TFunction<'chapters'>,
  finding: EditorFinding,
  modelName: ModelNames,
  areaName: AreaNames,
): string {
  switch (finding.code) {
    case 'CHAPTER_TITLE_EMPTY':
      return t('chapters:editor.findings.CHAPTER_TITLE_EMPTY');
    case 'CHAPTER_CONTENT_EMPTY':
      return t('chapters:editor.findings.CHAPTER_CONTENT_EMPTY');
    case 'AREA_LINK_MISSING':
      return t('chapters:editor.findings.AREA_LINK_MISSING', { text: text(finding, 'text') });
    case 'CHAPTER_MAIN_MODEL_MISSING':
      return t('chapters:editor.findings.CHAPTER_MAIN_MODEL_MISSING');
    case 'DOCUMENT_TOO_LARGE':
      return t('chapters:editor.findings.DOCUMENT_TOO_LARGE');
    case 'LINK_TEXT_NOT_DESCRIPTIVE':
      return t('chapters:editor.findings.LINK_TEXT_NOT_DESCRIPTIVE', { text: text(finding, 'text') });
    case 'IMAGE_ALT_MISSING':
      return t('chapters:editor.findings.IMAGE_ALT_MISSING');
    case 'IMAGE_CREDIT_MISSING':
      return t('chapters:editor.findings.IMAGE_CREDIT_MISSING', { count: Number(finding.params?.['count'] ?? 1) });
    case 'SUBCHAPTER_WITHOUT_MODEL':
      return t('chapters:editor.findings.SUBCHAPTER_WITHOUT_MODEL', { title: text(finding, 'title') });
    case 'SUBCHAPTER_WITHOUT_TEXT':
      return t('chapters:editor.findings.SUBCHAPTER_WITHOUT_TEXT', { title: text(finding, 'title') });
    case 'SUBCHAPTER_MODEL_ORPHANED': {
      const model = modelName(text(finding, 'modelId'));
      const title = text(finding, 'title');
      return title
        ? t('chapters:editor.findings.SUBCHAPTER_MODEL_ORPHANED', { title, model })
        : t('chapters:editor.findings.SUBCHAPTER_MODEL_ORPHANED_UNTITLED', { model });
    }
    case 'MAIN_AREA_MISSING':
      return t('chapters:editor.findings.MAIN_AREA_MISSING', {
        place: text(finding, 'place'),
        title: text(finding, 'title'),
      });
    case 'SUBCHAPTER_MAIN_AREA_ORPHANED': {
      const area =
        text(finding, 'area') ||
        areaName(text(finding, 'modelId'), text(finding, 'textureId'), text(finding, 'areaId'));
      const title = text(finding, 'title');
      return title
        ? t('chapters:editor.findings.SUBCHAPTER_MAIN_AREA_ORPHANED', { title, area })
        : t('chapters:editor.findings.SUBCHAPTER_MAIN_AREA_ORPHANED_UNTITLED', { area });
    }
    case 'INTERNAL_LINK_MISSING': {
      const kind = text(finding, 'kind');
      return t('chapters:editor.findings.INTERNAL_LINK_MISSING', {
        text: text(finding, 'text'),
        kind: kind === 'model' ? 'model' : kind === 'quiz' ? 'quiz' : 'chapter',
      });
    }
    case 'INTERNAL_LINK_DRAFT': {
      const kind = text(finding, 'kind');
      return t('chapters:editor.findings.INTERNAL_LINK_DRAFT', {
        text: text(finding, 'text'),
        kind: kind === 'model' ? 'model' : kind === 'quiz' ? 'quiz' : 'chapter',
      });
    }
    case 'INTERNAL_LINK_RESTRICTED':
      return t('chapters:editor.findings.INTERNAL_LINK_RESTRICTED', { text: text(finding, 'text') });
    case 'TABLE_HEADINGS_MISSING':
      return t('chapters:editor.findings.TABLE_HEADINGS_MISSING');
    case 'TABLE_CAPTION_MISSING':
      return t('chapters:editor.findings.TABLE_CAPTION_MISSING');
    case 'HEADING_LEVEL_SKIPPED':
      return t('chapters:editor.findings.HEADING_LEVEL_SKIPPED', {
        from: Number(finding.params?.['from'] ?? 0),
        to: Number(finding.params?.['to'] ?? 0),
      });
    case 'MOODLE_BLOCK_UNCONVERTED':
      return t('chapters:editor.findings.MOODLE_BLOCK_UNCONVERTED');
    default:
      return serverFieldText(t, finding.code, finding.params);
  }
}

/** Field-error codes of createChapter / updateChapter that are not check findings (chapter.yaml, PLAN-M2 §8). */
export function serverFieldText(
  t: TFunction<'chapters'>,
  code: string,
  params: Record<string, unknown> | undefined,
): string {
  switch (code) {
    case 'SUBCHAPTER_HEADING_INVALID':
      return t('chapters:editor.findings.SUBCHAPTER_HEADING_INVALID');
    case 'SUBCHAPTER_HEADING_DUPLICATE':
      return t('chapters:editor.findings.SUBCHAPTER_HEADING_DUPLICATE');
    case 'CHAPTER_TOO_MANY_MODELS':
      return t('chapters:editor.findings.CHAPTER_TOO_MANY_MODELS', { max: Number(params?.['max'] ?? 20) });
    case 'MODEL_NOT_FOUND':
      return t('chapters:editor.findings.MODEL_NOT_FOUND');
    case 'CONTENT_INVALID':
      return params?.['reason'] === 'image-data-url'
        ? t('chapters:editor.findings.IMAGE_DATA_URL')
        : t('chapters:editor.findings.CONTENT_INVALID');
    default:
      return t('chapters:editor.findings.BLOCK_INVALID');
  }
}
