// The row of one file of the form: its state in words, what is known about it, and its buttons.
import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { FileRow, type FileStatus } from '@mish/ui/file-list';
import { useProblemText } from '../common/problem';
import { uploadFailureText, useSizeText } from './fileText';
import { isBackground, type FileEntry } from './files';
import { duplicateColorsText, findingText, serverReason } from './findingText';
import styles from './ModelForm.module.css';

const statusOf: Record<FileEntry['status'], FileStatus> = {
  invalid: 'blocked',
  uploading: 'uploading',
  checking: 'checking',
  clean: 'clean',
  blocked: 'blocked',
  rejected: 'blocked',
  interrupted: 'unverified',
};

export function FileEntryRow({
  entry,
  id,
  retryId,
  removeId,
  highlighted,
  isMain,
  detail,
  onRetry,
  onRemove,
}: {
  entry: FileEntry;
  id: string;
  retryId: string;
  removeId: string;
  highlighted: boolean;
  /** The main texture. */
  isMain: boolean;
  /** Further fields of the file under its row. */
  detail?: ReactNode;
  /** "Zkusit znovu", with the pressed element. */
  onRetry: (target: Element) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  const sizeText = useSizeText();
  const statusLabel = {
    invalid: t('file.status.invalid'),
    uploading: t('file.status.uploading', { percent: entry.progress }),
    checking: entry.delayed ? t('file.status.delayed') : t('file.status.checking'),
    clean: t('file.status.clean'),
    blocked: t('file.status.blocked'),
    rejected: t('file.status.rejected'),
    interrupted: t('file.status.interrupted'),
  }[entry.status];
  const reason = entry.status === 'rejected' ? serverReason(entry.problem) : undefined;
  const duplicates =
    entry.status === 'invalid' ? duplicateColorsText(t, entry.check.errors, entry.file.name) : undefined;
  const error = reason
    ? findingText(t, { code: reason, severity: 'error', fileName: entry.file.name })
    : entry.status === 'invalid'
      ? (duplicates?.message ??
        entry.check.errors.map((f) => findingText(t, { ...f, fileName: entry.file.name })).join(' '))
      : entry.status === 'blocked' || entry.status === 'rejected' || entry.status === 'interrupted'
        ? uploadFailureText(t, problemText, entry)
        : undefined;
  const meta = [
    entry.stored ? t('file.stored') : null,
    entry.tookOver ? t('file.tookOver') : null,
    isBackground(entry) ? t('file.background') : null,
    isMain ? t('file.isMain') : null,
    entry.check.areas !== undefined ? t('file.areas', { count: entry.check.areas }) : null,
    ...entry.check.warnings.map((w) => findingText(t, { ...w, fileName: entry.file.name })),
  ].filter(Boolean);
  return (
    <FileRow
      id={id}
      highlighted={highlighted}
      name={entry.file.name}
      typeLabel={(entry.check.type ?? entry.file.name.split('.').pop() ?? '?').toUpperCase()}
      size={entry.stored && entry.file.size === 0 ? '' : sizeText(entry.file.size)}
      status={entry.stored ? 'ready' : statusOf[entry.status]}
      statusLabel={entry.stored ? t('file.stored') : statusLabel}
      {...(meta.length ? { meta: meta.join(' · ') } : {})}
      {...(entry.status === 'uploading'
        ? {
            progress: {
              label: t('file.progress', { name: entry.file.name }),
              value: entry.progress,
              announcement: (percent) => t('file.progressAnnounce', { name: entry.file.name, percent }),
            },
          }
        : {})}
      {...(detail ? { detail } : {})}
      {...(error ? { error } : {})}
      {...(duplicates
        ? {
            errorDetail: (
              <ul>
                {duplicates.colors.map((color) => (
                  <li key={color}>{color}</li>
                ))}
              </ul>
            ),
          }
        : {})}
      actions={
        <>
          {entry.status === 'interrupted' ? (
            <Button variant="secondary" id={retryId} onPress={(event) => onRetry(event.target)}>
              {t('file.retry')}
              <span className={styles.visuallyHidden}> {entry.file.name}</span>
            </Button>
          ) : null}
          <Button variant="quiet" id={removeId} onPress={onRemove}>
            {t('file.remove')}
            <span className={styles.visuallyHidden}> {entry.file.name}</span>
          </Button>
        </>
      }
    />
  );
}
