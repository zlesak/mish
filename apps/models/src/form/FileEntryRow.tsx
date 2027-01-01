// The row of one file of the form: its state in words, what is known about it, and its buttons.
import type { ReactNode } from 'react';
import { useTranslation, type TFunction } from '@mish/i18n';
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

/** The state of the file in words. */
function statusText(t: TFunction<'models'>, entry: FileEntry): string {
  return {
    invalid: t('file.status.invalid'),
    uploading: t('file.status.uploading', { percent: entry.progress }),
    checking: entry.delayed ? t('file.status.delayed') : t('file.status.checking'),
    clean: t('file.status.clean'),
    blocked: t('file.status.blocked'),
    rejected: t('file.status.rejected'),
    interrupted: t('file.status.interrupted'),
  }[entry.status];
}

/** Why the file did not get through, and the colours the areas file has twice. */
function useFileError(entry: FileEntry) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  const { status, file, check } = entry;
  const reason = status === 'rejected' ? serverReason(entry.problem) : undefined;
  const duplicates = status === 'invalid' ? duplicateColorsText(t, check.errors, file.name) : undefined;
  if (reason) return { error: findingText(t, { code: reason, severity: 'error', fileName: file.name }), duplicates };
  if (status === 'invalid') {
    const all = () => check.errors.map((f) => findingText(t, { ...f, fileName: file.name })).join(' ');
    return { error: duplicates?.message ?? all(), duplicates };
  }
  const uploadFailed = status === 'blocked' || status === 'rejected' || status === 'interrupted';
  return { error: uploadFailed ? uploadFailureText(t, problemText, entry) : undefined, duplicates };
}

/** What else is known about the file, in one line. */
function metaText(t: TFunction<'models'>, entry: FileEntry, isMain: boolean): string {
  return [
    entry.stored ? t('file.stored') : null,
    entry.tookOver ? t('file.tookOver') : null,
    isBackground(entry) ? t('file.background') : null,
    isMain ? t('file.isMain') : null,
    entry.check.areas !== undefined ? t('file.areas', { count: entry.check.areas }) : null,
    ...entry.check.warnings.map((w) => findingText(t, { ...w, fileName: entry.file.name })),
  ]
    .filter(Boolean)
    .join(' · ');
}

const DuplicateColors = ({ colors }: { colors: readonly string[] }) => (
  <ul>
    {colors.map((color) => (
      <li key={color}>{color}</li>
    ))}
  </ul>
);

/** "Zkusit znovu" of a broken upload, and "Odebrat". */
function FileRowActions({
  entry,
  retryId,
  removeId,
  onRetry,
  onRemove,
}: Pick<RowProps, 'entry' | 'retryId' | 'removeId' | 'onRetry' | 'onRemove'>) {
  const { t } = useTranslation('models');
  return (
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
  );
}

interface RowProps {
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
}

export function FileEntryRow(props: RowProps) {
  const { entry, id, highlighted, isMain, detail } = props;
  const { t } = useTranslation('models');
  const sizeText = useSizeText();
  const { error, duplicates } = useFileError(entry);
  const meta = metaText(t, entry, isMain);
  return (
    <FileRow
      id={id}
      highlighted={highlighted}
      name={entry.file.name}
      typeLabel={(entry.check.type ?? entry.file.name.split('.').pop() ?? '?').toUpperCase()}
      size={entry.stored && entry.file.size === 0 ? '' : sizeText(entry.file.size)}
      status={entry.stored ? 'ready' : statusOf[entry.status]}
      statusLabel={entry.stored ? t('file.stored') : statusText(t, entry)}
      {...(meta ? { meta } : {})}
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
      {...(duplicates ? { errorDetail: <DuplicateColors colors={duplicates.colors} /> } : {})}
      actions={<FileRowActions {...props} />}
    />
  );
}
