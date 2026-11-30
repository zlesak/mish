import { useEffect, useRef, useState } from 'react';
import { isApiError, UploadInterruptedError } from '@mish/api-client';
import { getChapterSummary } from '@mish/api-client/chapters';
import type { MoodleImportSummary, Operation, Problem } from '@mish/api-client/operations';
import { problemMessage, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Dialog } from '@mish/ui/dialog';
import { DropZone } from '@mish/ui/drop-zone';
import { Notification } from '@mish/ui/notification';
import { Progress } from '@mish/ui/progress';
import { StatusBadge } from '@mish/ui/status-badge';
import { showToast } from '@mish/ui/toast';
import { ModelPicker } from '../common/ModelPicker';
import { notConverted, skippedText } from './skippedText';
import { startImport } from './startImport';
import { useOperation } from './useOperation';
import styles from './MoodleImportDialog.module.css';

type Phase =
  | { kind: 'form' }
  | { kind: 'uploading'; percent: number }
  | { kind: 'processing'; operation: Operation }
  | { kind: 'done'; summary: MoodleImportSummary; name: string | null }
  | {
      kind: 'failed';
      problem: Problem | { code: string; params?: Record<string, unknown> };
      /** A text of its own instead of the problem's (an interrupted upload names what happened). */
      text?: string;
      title?: string;
    };

export interface MoodleImportDialogProps {
  onClose: () => void;
  /** After a successful import: opens M2-10's editor with the new draft. */
  onOpenEditor: (chapterId: string) => void;
}

/** Share of the bar the upload takes; the operation's own percent fills the rest. */
const UPLOAD_SHARE = 30;

/**
 * Import of a Moodle book (#25, #115, board KDoplnky "Import z Moodle"): the main model first (D1, published models
 * only), then the ZIP; the upload with progress, the operation over SSE, then the summary with what was converted and
 * what was not, or "Tento soubor neumíme importovat" with the way to export a book from Moodle.
 */
export default function MoodleImportDialog({ onClose, onOpenEditor }: MoodleImportDialogProps) {
  const { t, i18n } = useTranslation('chapters');
  const [model, setModel] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  const [operationStart, setOperationStart] = useState<Operation | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const live = useOperation(operationStart, (finished) => {
    if (finished.state === 'succeeded' && finished.result && typeof finished.result === 'object') {
      const summary = finished.result as MoodleImportSummary;
      setPhase({ kind: 'done', summary, name: null });
      getChapterSummary(summary.chapterId).then(
        (chapter) => setPhase({ kind: 'done', summary, name: chapter.name ?? null }),
        () => undefined,
      );
    } else setPhase({ kind: 'failed', problem: finished.error ?? { code: 'INTERNAL_ERROR' } });
  });
  const operation = phase.kind === 'processing' ? (live ?? phase.operation) : null;

  const chooseFile = (files: File[]) => {
    const chosen = files[0];
    if (!chosen) return;
    if (!/\.zip$/i.test(chosen.name)) {
      setFile(null);
      setFileError(t('import.file.notZip'));
      return;
    }
    setFileError(null);
    setFile(chosen);
  };

  const start = () => {
    if (!model || !file) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase({ kind: 'uploading', percent: 0 });
    startImport({
      file,
      mainModelId: model.id,
      idempotencyKey: crypto.randomUUID(),
      onProgress: (percent) => setPhase({ kind: 'uploading', percent }),
      signal: controller.signal,
    }).then(
      (started) => {
        setPhase({ kind: 'processing', operation: started });
        setOperationStart(started);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof UploadInterruptedError) {
          // The connection dropped while the file was going up: nothing was imported, uploading again is the fix.
          setPhase({
            kind: 'failed',
            problem: { code: 'INTERNAL_ERROR' },
            title: t('import.failed.interruptedTitle'),
            text: t('import.failed.interrupted'),
          });
          return;
        }
        setPhase({ kind: 'failed', problem: isApiError(error) ? error : { code: 'INTERNAL_ERROR' } });
      },
    );
  };

  const reset = () => {
    setFile(null);
    setOperationStart(null);
    setPhase({ kind: 'form' });
  };

  const close = () => {
    abortRef.current?.abort();
    // Only the live view stops; the server keeps converting, and the draft appears in the teacher's list (M2-11 UI).
    if (phase.kind === 'processing')
      showToast({ tone: 'info', title: t('import.background.title'), description: t('import.background.text') });
    onClose();
  };

  const busy = phase.kind === 'uploading' || phase.kind === 'processing';
  const title =
    phase.kind === 'done'
      ? notConverted(phase.summary.skipped).length > 0
        ? t('import.done.titleWarnings')
        : t('import.done.title')
      : busy
        ? t('import.progress.title')
        : t('import.title');

  return (
    <>
      <Dialog
        isOpen
        onOpenChange={(open) => (open ? undefined : close())}
        title={title}
        closeLabel={t('import.close')}
        actions={() => {
          if (phase.kind === 'form')
            return (
              <>
                <Button variant="quiet" onPress={close}>
                  {t('import.cancel')}
                </Button>
                <Button onPress={start} isDisabled={!model || !file}>
                  {t('import.start')}
                </Button>
              </>
            );
          if (phase.kind === 'processing')
            return (
              <Button variant="quiet" onPress={close}>
                {t('import.background.close')}
              </Button>
            );
          if (phase.kind === 'uploading')
            return (
              <Button variant="quiet" onPress={close}>
                {t('import.cancel')}
              </Button>
            );
          if (phase.kind === 'done')
            return <Button onPress={() => onOpenEditor(phase.summary.chapterId)}>{t('import.done.openEditor')}</Button>;
          if (phase.kind === 'failed')
            return (
              <>
                <Button variant="quiet" onPress={close}>
                  {t('import.close')}
                </Button>
                <Button onPress={reset}>{t('import.failed.again')}</Button>
              </>
            );
          return null;
        }}
      >
        <div className={styles['body']} aria-busy={busy}>
          {phase.kind === 'form' && (
            <>
              <p className={styles['text']}>{t('import.intro')}</p>
              <div className={styles['model']}>
                <span className={styles['label']} id="moodle-import-model">
                  {t('import.model.label')}
                </span>
                <span aria-labelledby="moodle-import-model" className={styles['value']}>
                  {model ? model.name : t('import.model.none')}
                </span>
                <Button variant="secondary" onPress={() => setPicking(true)}>
                  {model ? t('import.model.change') : t('import.model.choose')}
                </Button>
              </div>
              <p className={styles['hint']}>{model ? t('import.model.hint') : t('import.file.needModel')}</p>
              <DropZone
                title={t('import.file.title')}
                description={t('import.file.description')}
                buttonLabel={t('import.file.button')}
                accept=".zip,application/zip"
                multiple={false}
                isDisabled={!model}
                onFiles={chooseFile}
              />
              {file && <p className={styles['text']}>{t('import.file.chosen', { name: file.name })}</p>}
              {fileError && (
                <p className={styles['error']} role="alert">
                  {fileError}
                </p>
              )}
            </>
          )}
          {busy && (
            <ImportProgress
              fileName={file?.name ?? ''}
              percent={
                phase.kind === 'uploading'
                  ? Math.round((phase.percent * UPLOAD_SHARE) / 100)
                  : UPLOAD_SHARE + Math.round(((operation?.progress?.percent ?? 0) * (100 - UPLOAD_SHARE)) / 100)
              }
              step={phase.kind === 'uploading' ? 'UPLOAD' : (operation?.progress?.step ?? 'WAITING')}
            />
          )}
          {phase.kind === 'done' && <Summary summary={phase.summary} name={phase.name} />}
          {phase.kind === 'failed' && (
            <Notification tone="danger" title={phase.title ?? t('import.failed.title')}>
              <p className={styles['text']}>{phase.text ?? problemMessage(i18n, phase.problem)}</p>
              {phase.problem.code === 'ARCHIVE_REJECTED' && (
                <p className={styles['text']}>{t('import.failed.guide')}</p>
              )}
            </Notification>
          )}
        </div>
      </Dialog>
      <ModelPicker
        target={picking ? { subchapterTitle: null, ...(model ? { selectedId: model.id } : {}) } : null}
        onSelect={(chosen) => {
          setModel(chosen);
          setPicking(false);
        }}
        onClose={() => setPicking(false)}
      />
    </>
  );
}

function ImportProgress({ fileName, percent, step }: { fileName: string; percent: number; step: string }) {
  const { t } = useTranslation('chapters');
  const stepText = (() => {
    switch (step) {
      case 'UPLOAD':
        return t('import.progress.upload', { name: fileName });
      case 'VIRUS_SCAN':
        return t('import.progress.VIRUS_SCAN');
      case 'ARCHIVE':
        return t('import.progress.ARCHIVE');
      case 'CHAPTER':
        return t('import.progress.CHAPTER');
      default:
        return t('import.progress.waiting');
    }
  })();
  return (
    <>
      <p className={styles['text']}>
        <b>{fileName}</b>
      </p>
      <Progress
        label={t('import.progress.label')}
        value={percent}
        announcement={(p) => t('import.progress.announce', { percent: p })}
      />
      <p className={styles['hint']} role="status">
        {stepText}
      </p>
    </>
  );
}

/** Stable keys for summary rows: code + source + the repeat count of that pair (the list never reorders). */
function keyed<T extends { code: string; source?: string }>(items: readonly T[]) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = `${item.code}|${item.source ?? ''}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { key: `${base}|${n}`, item };
  });
}

function Summary({ summary, name }: { summary: MoodleImportSummary; name: string | null }) {
  const { t } = useTranslation('chapters');
  const missing = notConverted(summary.skipped);
  return (
    <>
      <p className={styles['text']}>
        {t('import.done.created', {
          name: name ? `„${name}“` : '',
          subchapters: summary.subchapters,
          images: summary.images ?? 0,
        })}{' '}
        <StatusBadge tone="neutral" label={t('import.done.draft')} />
      </p>
      <Notification tone="success" title={t('import.done.converted')} live="polite">
        <p className={styles['text']}>{t('import.done.convertedText')}</p>
      </Notification>
      {missing.length > 0 && (
        <Notification tone="warning" title={t('import.done.skipped', { count: missing.length })} live="polite">
          <ul className={styles['list']}>
            {keyed(missing).map(({ key, item }) => (
              <li key={key}>
                {item.source
                  ? t('import.done.source', { text: skippedText(t, item), source: item.source })
                  : skippedText(t, item)}
              </li>
            ))}
          </ul>
          <p className={styles['text']}>{t('import.done.skippedHint')}</p>
        </Notification>
      )}
      <p className={styles['hint']}>{t('import.done.modelsHint')}</p>
    </>
  );
}
