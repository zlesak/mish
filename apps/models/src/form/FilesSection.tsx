// "Soubory modelu": the drop zone, the files in their groups, and where the keyboard goes when a row moves, goes or
// is uploaded again.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { DropZone, FileGroup } from '@mish/ui/drop-zone';
import { FileList, FileRow } from '@mish/ui/file-list';
import { LazyDialog } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import { FileEntryRow } from './FileEntryRow';
import { fileRowId, useSizeText } from './fileText';
import { isBackground, type FileEntry } from './files';
import type { useUploads } from './useUploads';
import styles from './ModelForm.module.css';

export function FilesSection({
  baseId,
  uploads,
  hasStoredFiles,
  highlighted,
  mainKey,
  glbOwn,
  onMainChoice,
}: {
  baseId: string;
  uploads: ReturnType<typeof useUploads>;
  /** An edited model with files. */
  hasStoredFiles: boolean;
  /** The row a Kontrola link led to. */
  highlighted: string | null;
  mainKey: string | null;
  /** The GLB keeps its own texture, so there is no main one to choose. */
  glbOwn: boolean;
  onMainChoice: (key: string) => void;
}) {
  const { t } = useTranslation('models');
  const sizeText = useSizeText();
  const { entries, picked, settled } = uploads;
  const [confirmRemove, setConfirmRemove] = useState<FileEntry | null>(null);
  const groupAnchor = (group: string) => `${baseId}-group-${group}`;
  const rowId = (key: string) => fileRowId(baseId, key);
  // #443: "Zkusit znovu" of a file gives way to the progress of its new upload (it may take a while), so a press from the
  // keyboard puts the focus at once on the row's "Odebrat", which stays. If the upload breaks off again and the focus is
  // still there, it goes on to the new "Zkusit znovu"; checked or refused, it stays on "Odebrat".
  const retryButtonId = (key: string) => `${baseId}-retry-${key}`;
  const removeButtonId = (key: string) => `${baseId}-remove-${key}`;
  const parkedRef = useRef<string | null>(null);
  useEffect(() => {
    const key = parkedRef.current;
    if (key === null) return;
    const entry = entries.find((e) => e.key === key);
    if (entry?.status === 'uploading' || entry?.status === 'checking') return;
    parkedRef.current = null;
    if (entry?.status === 'interrupted' && document.activeElement === document.getElementById(removeButtonId(key)))
      document.getElementById(retryButtonId(key))?.focus();
  });
  // A removed row takes the focus with it: it goes to the row that followed, after the last one to "Vybrat soubory".
  const filesRef = useRef<HTMLElement>(null);
  const removedRef = useRef<{ next: string | undefined } | null>(null);
  const movedRef = useRef<string | null>(null);
  useEffect(() => {
    const removed = removedRef.current;
    if (!removed) return;
    removedRef.current = null;
    // A removed row did not move.
    movedRef.current = null;
    // The drop zone's button is the first one of the section.
    const target = removed.next
      ? document.getElementById(rowId(removed.next))
      : filesRef.current?.querySelector('button');
    target?.focus();
  });
  // A failed row gives way to a new file of its name: the keyboard goes on to that file's row (MOD-044).
  const takenRef = useRef<string | null>(null);
  useEffect(() => {
    const key = takenRef.current;
    if (key === null) return;
    takenRef.current = null;
    const next = entries.find((e) => e.tookOver && e.tookPlaceOf?.includes(key));
    if (next) document.getElementById(rowId(next.key))?.focus();
  });
  // A checked file moves from the list of the picked ones to its group: the keyboard stays with it.
  useEffect(() => {
    const key = movedRef.current;
    if (key === null) return;
    movedRef.current = null;
    (document.getElementById(removeButtonId(key)) ?? filesRef.current?.querySelector('button'))?.focus();
  });
  // After a question about an added file the keyboard goes to the file that stays. Before React Aria gives it back to
  // where the dialog was opened from, which it leaves be then.
  useEffect(() => {
    if (settled) document.getElementById(fileRowId(baseId, settled.key))?.focus();
  }, [settled, baseId]);
  const groups = {
    model: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'obj' || e.check.type === 'glb')),
    textures: entries.filter((e) => e.status !== 'invalid' && (e.check.type === 'jpeg' || e.check.type === 'png')),

    areas: entries.filter((e) => e.status !== 'invalid' && e.check.type === 'csv'),
    invalid: entries.filter((e) => e.status === 'invalid'),
  };
  const choosable = groups.textures.filter((e) => !isBackground(e));
  const removeFile = (key: string) => {
    const shown = [...picked, ...groups.model, ...groups.textures, ...groups.areas, ...groups.invalid];
    removedRef.current = { next: shown[shown.findIndex((e) => e.key === key) + 1]?.key };
    uploads.remove(key);
  };
  /** Removing the model file the model could be saved with asks first (there is one, FILE-013). */
  const removeAsked = (entry: FileEntry) => (isUsableModel(entry) ? setConfirmRemove(entry) : removeFile(entry.key));
  const row = (entry: FileEntry, detail?: ReactNode) => (
    <KeepsFocus key={entry.key} rowId={rowId(entry.key)} onLeft={() => (takenRef.current = entry.key)}>
      <FileEntryRow
        entry={entry}
        id={rowId(entry.key)}
        retryId={retryButtonId(entry.key)}
        removeId={removeButtonId(entry.key)}
        highlighted={highlighted === entry.key}
        isMain={entry.key === mainKey}
        detail={detail}
        onRetry={(target) => {
          if (target === document.activeElement) {
            document.getElementById(removeButtonId(entry.key))?.focus();
            parkedRef.current = entry.key;
          }
          uploads.retry(entry.key);
        }}
        onRemove={() => removeAsked(entry)}
      />
    </KeepsFocus>
  );
  return (
    <>
      <section ref={filesRef} aria-labelledby={`${baseId}-files`} className={styles.panel}>
        <h2 id={`${baseId}-files`} className={styles.h2}>
          {t('form.filesTitle')}
        </h2>
        {hasStoredFiles ? <p className={styles.hint}>{t('form.editFilesHint')}</p> : null}
        <DropZone
          title={t('form.drop.title')}
          description={t('form.drop.text')}
          buttonLabel={t('form.drop.button')}
          accept=".obj,.glb,.jpg,.jpeg,.png,.csv"
          onFiles={uploads.add}
        />
        <div className={styles.groups}>
          {/* There from the start, so that a row added to it is said. */}
          <div className={picked.length > 0 ? undefined : styles.noPicked}>
            <FileList {...(picked.length > 0 ? { label: t('form.picked') } : null)}>
              {picked.map(({ key, file }) => (
                <KeepsFocus key={key} rowId={rowId(key)} onLeft={() => (movedRef.current = key)}>
                  <FileRow
                    id={rowId(key)}
                    highlighted={highlighted === key}
                    name={file.name}
                    typeLabel={(file.name.split('.').pop() ?? '?').toUpperCase()}
                    size={sizeText(file.size)}
                    status="checking"
                    statusLabel={t('file.status.checking')}
                    actions={
                      <Button variant="quiet" id={removeButtonId(key)} onPress={() => removeFile(key)}>
                        {t('file.remove')}
                        <span className={styles.visuallyHidden}> {file.name}</span>
                      </Button>
                    }
                  />
                </KeepsFocus>
              ))}
            </FileList>
          </div>
          <FileGroup
            id={groupAnchor('model')}
            title={t('form.group.model')}
            hint={t('form.group.modelHint')}
            status={
              groups.model.some((e) => e.status === 'clean')
                ? { tone: 'ok', label: t('form.group.done') }
                : { tone: 'todo', label: t('form.group.missing') }
            }
          >
            <FileList label={t('form.group.model')}>{groups.model.map((e) => row(e))}</FileList>
          </FileGroup>
          <FileGroup id={groupAnchor('textures')} title={t('form.group.textures')} hint={t('form.group.texturesHint')}>
            <FileList label={t('form.group.textures')}>
              {groups.textures.map((e) =>
                isBackground(e)
                  ? // A stored background image (API-only role) is kept as it is – no name, no main choice.
                    row(e)
                  : row(
                      e,
                      <div className={styles.textureDetail}>
                        <TextField
                          label={t('file.textureName', { name: e.file.name })}
                          value={e.label}
                          onChange={(value) => uploads.setLabel(e.key, value)}
                          maxLength={200}
                        />
                        {!glbOwn && choosable.length > 1 ? (
                          <label className={styles.mainChoice}>
                            <input
                              type="radio"
                              name={`${baseId}-main`}
                              checked={e.key === mainKey}
                              disabled={e.status !== 'clean'}
                              onChange={() => onMainChoice(e.key)}
                            />
                            <span>{t('file.mainChoice')}</span>{' '}
                            <span className={styles.visuallyHidden}>{e.file.name}</span>
                          </label>
                        ) : null}
                      </div>,
                    ),
              )}
            </FileList>
          </FileGroup>
          <FileGroup id={groupAnchor('areas')} title={t('form.group.areas')} hint={t('form.group.areasHint')}>
            <FileList label={t('form.group.areas')}>{groups.areas.map((e) => row(e))}</FileList>
          </FileGroup>
          {groups.invalid.length > 0 ? (
            <FileGroup
              id={groupAnchor('invalid')}
              title={t('form.group.invalid')}
              hint={t('form.group.invalidHint')}
              invalid
            >
              <FileList label={t('form.group.invalid')}>{groups.invalid.map((e) => row(e))}</FileList>
            </FileGroup>
          ) : null}
        </div>
        {/* There from the start; an added paragraph is read, a removed one is not. */}
        <div role="status" aria-live="polite" aria-atomic="false" className={styles.visuallyHidden}>
          {entries
            .filter((e) => e.tookOver)
            .map((e) => (
              <p key={e.key}>{t('file.tookOverAnnounce', { name: e.file.name })}</p>
            ))}
        </div>
      </section>

      <LazyDialog
        isOpen={confirmRemove !== null}
        onOpenChange={(open) => !open && setConfirmRemove(null)}
        role="alertdialog"
        title={t('file.removeModel.title', { name: confirmRemove?.file.name ?? '' })}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('file.removeModel.keep')}
            </Button>
            <Button
              onPress={() => {
                if (confirmRemove) removeFile(confirmRemove.key);
                setConfirmRemove(null);
              }}
            >
              {t('file.removeModel.remove')}
            </Button>
          </>
        )}
      >
        <p>{t('file.removeModel.text')}</p>
      </LazyDialog>
    </>
  );
}

/** Says when the row `rowId` is taken away with the focus in it. */
function KeepsFocus({ rowId, onLeft, children }: { rowId: string; onLeft: () => void; children: ReactNode }) {
  const latestRef = useRef({ rowId, onLeft });
  useLayoutEffect(() => {
    latestRef.current = { rowId, onLeft };
  });
  useLayoutEffect(
    () => () => {
      // Runs before the row leaves the page.
      if (document.getElementById(latestRef.current.rowId)?.contains(document.activeElement))
        latestRef.current.onLeft();
    },
    [],
  );
  return children;
}

/** A model file the model could be saved with: not one the form or the server refused. */
const isUsableModel = ({ check, status }: FileEntry) =>
  (check.type === 'obj' || check.type === 'glb') && !['invalid', 'blocked', 'rejected'].includes(status);
