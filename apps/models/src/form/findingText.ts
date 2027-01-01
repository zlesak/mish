import type { TFunction } from '@mish/i18n';
import type { FormFinding } from './files';

/** What the server's file check may name as its reason: said in the form's words, the problem's text is about types. */
const SERVER_REASONS: ReadonlySet<string> = new Set([
  'FILE_EMPTY',
  'FILE_CORRUPTED',
  'IMAGE_BROKEN',
  'GLB_NO_GEOMETRY',
  'CSV_ENCODING',
]);

export const serverReason = (problem: unknown): string | undefined =>
  (problem as { errors?: readonly { code: string }[] } | null | undefined)?.errors?.find((e) =>
    SERVER_REASONS.has(e.code),
  )?.code;

/**
 * The text of a finding of the upload form, from the `models` catalogue (literal keys, so check:i18n sees every one).
 * An unknown code (a newer @mish/model-files) gets the generic sentence instead of a raw code.
 */
export function findingText(t: TFunction<'models'>, finding: FormFinding): string {
  const p = { ...finding.params, file: finding.fileName ?? '' };
  switch (finding.code) {
    case 'FORM_NAME_MISSING':
      return t('models:check.FORM_NAME_MISSING');
    case 'FORM_MODEL_MISSING':
      return t('models:check.FORM_MODEL_MISSING');
    case 'FILE_TOO_LARGE':
      return t('models:check.FILE_TOO_LARGE', p);
    case 'FILE_EMPTY':
      return t('models:check.FILE_EMPTY', p);
    case 'FILE_TYPE_UNKNOWN':
      return t('models:check.FILE_TYPE_UNKNOWN', p);
    case 'FILE_EXTENSION_MISMATCH':
      return t('models:check.FILE_EXTENSION_MISMATCH', p);
    case 'FILE_CORRUPTED':
      return t('models:check.FILE_CORRUPTED', p);
    case 'FILE_UNREADABLE':
      return t('models:check.FILE_UNREADABLE', p);
    case 'IMAGE_BROKEN':
      return t('models:check.IMAGE_BROKEN', p);
    case 'GLB_NO_GEOMETRY':
      return t('models:check.GLB_NO_GEOMETRY', p);
    case 'GLB_COMPRESSION_UNSUPPORTED':
      return t('models:check.GLB_COMPRESSION_UNSUPPORTED', p);
    case 'OBJ_EXTERNAL_REFERENCE':
      return t('models:check.OBJ_EXTERNAL_REFERENCE', p);
    case 'OBJ_MATERIAL_IGNORED':
      return t('models:check.OBJ_MATERIAL_IGNORED', p);
    case 'OBJ_WITHOUT_TEXTURE_COORDS':
      return t('models:check.OBJ_WITHOUT_TEXTURE_COORDS', p);
    case 'CSV_ROW_FORMAT':
      return t('models:check.CSV_ROW_FORMAT', p);
    case 'CSV_COLOR_FORMAT':
      return t('models:check.CSV_COLOR_FORMAT', p);
    case 'CSV_NAME_EMPTY':
      return t('models:check.CSV_NAME_EMPTY', p);
    case 'CSV_COLOR_DUPLICATE':
      return t('models:check.CSV_COLOR_DUPLICATE', { ...p, advice: t('models:check.CSV_COLOR_DUPLICATE_ADVICE') });
    case 'CSV_COLOR_DUPLICATE_MORE':
      return t('models:check.CSV_COLOR_DUPLICATE_MORE', p);
    case 'CSV_ENCODING':
      return t('models:check.CSV_ENCODING', p);
    case 'TEXTURE_LARGE':
      return t('models:check.TEXTURE_LARGE', p);
    case 'AREA_COLORS_SIMILAR':
      return t('models:check.AREA_COLORS_SIMILAR', p);
    case 'AREA_COLOR_MISSING':
      return t('models:check.AREA_COLOR_MISSING', p);
    case 'AREA_COLOR_MISSING_NEAREST':
      return t('models:check.AREA_COLOR_MISSING_NEAREST', p);
    case 'AREA_COLOR_UNNAMED':
      return t('models:check.AREA_COLOR_UNNAMED', p);
    case 'ORIGIN_MISSING':
      return t('models:check.ORIGIN_MISSING');
    case 'TEXTURE_WITHOUT_AREAS':
      return t('models:check.TEXTURE_WITHOUT_AREAS', p);
    case 'FILE_UPLOADING':
      return t('models:check.FILE_UPLOADING', p);
    case 'FILE_CHECKING':
      return t('models:check.FILE_CHECKING', p);
    case 'FILE_BLOCKED':
      return t('models:check.FILE_BLOCKED', p);
    case 'FILE_REJECTED':
      return t('models:check.FILE_REJECTED', p);
    case 'FILE_INTERRUPTED':
      return t('models:check.FILE_INTERRUPTED', p);
    case 'UNPLACED_CSV_WITHOUT_TEXTURE':
      return t('models:check.UNPLACED_CSV_WITHOUT_TEXTURE', p);
    case 'UNPLACED_CSV_FOR_MAIN_TEXTURE':
      return t('models:check.UNPLACED_CSV_FOR_MAIN_TEXTURE', p);
    case 'UNPLACED_SECOND_CSV':
      return t('models:check.UNPLACED_SECOND_CSV', p);
    case 'UNPLACED_SECOND_MODEL':
      return t('models:check.UNPLACED_SECOND_MODEL', p);
    default:
      return t('models:check.unknown', p);
  }
}

/**
 * The row of a file with colours of several areas (MOD-043): the advice once and the colours as a list, where Kontrola
 * has a finding per colour. Undefined for other errors.
 */
export function duplicateColorsText(t: TFunction<'models'>, errors: readonly FormFinding[], file: string) {
  if (errors[0]?.code !== 'CSV_COLOR_DUPLICATE') return undefined;
  const colors = errors
    .filter((f) => f.code === 'CSV_COLOR_DUPLICATE')
    .map((f) => `${f.params!.color}: ${f.params!.names}`);
  const more = colors.length < errors.length;
  return {
    message: t('models:check.CSV_COLOR_DUPLICATE_ROW', {
      file,
      count: colors.length,
      more: more ? 'yes' : 'no',
      advice: t('models:check.CSV_COLOR_DUPLICATE_ADVICE'),
    }),
    colors: more ? [...colors, t('models:check.CSV_COLOR_DUPLICATE_LIST_MORE')] : colors,
  };
}
