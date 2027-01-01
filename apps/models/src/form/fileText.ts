// What the form says about a file, in its row, in Kontrola and in the dialogs.
import { isApiError } from '@mish/api-client';
import { useFormat, useTranslation } from '@mish/i18n';
import type { FileEntry } from './files';

const MB = 1024 * 1024;

/** The id of a file's row, the target of "Přejít na soubor". */
export const fileRowId = (baseId: string, key: string) => `${baseId}-file-${key}`;

export function useSizeText() {
  const { t } = useTranslation('models');
  const format = useFormat();
  return (bytes: number) =>
    bytes >= MB
      ? t('form.sizeMb', { size: format.number(bytes / MB, { maximumFractionDigits: 1 }) })
      : t('form.sizeKb', { size: format.number(Math.max(1, Math.round(bytes / 1024))) });
}

/** The server cut an upload that did not get through in the time it may take: worth another try on a faster line. */
export const isTooSlow = (problem: unknown): boolean =>
  isApiError(problem) && (problem.errors ?? []).some((e) => e.code === 'UPLOAD_TOO_SLOW');

/** Why the upload of a file did not get through: said by its row and, the same, by the check. */
export function uploadFailureText(
  t: ReturnType<typeof useTranslation<'models'>>['t'],
  problemText: (error: unknown) => string,
  entry: FileEntry,
): string {
  if (entry.status === 'interrupted' && !isApiError(entry.problem)) return t('file.interrupted');
  if (isApiError(entry.problem) && entry.problem.status === 429) return t('file.rateLimited');
  if (isTooSlow(entry.problem)) return t('file.tooSlow');
  return problemText(entry.problem);
}
