import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useIdempotencyKey } from '@mish/api-client/idempotency';
import { followOperation, isApiError } from '@mish/api-client';
import { getChapterSummary } from '@mish/api-client/chapters';
import type {
  MoodleImportSummary,
  MoodleImportSummarySkippedItem,
  Operation,
  Problem,
} from '@mish/api-client/operations';
import { problemMessage, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Dialog } from '@mish/ui/dialog';
import { DropZone } from '@mish/ui/drop-zone';
import { Notification } from '@mish/ui/notification';
import { LeaveGuardDialog, useLeaveGuard } from '@mish/ui/leave-guard';
import { Progress } from '@mish/ui/progress';
import { StatusBadge } from '@mish/ui/status-badge';
import { showToast } from '@mish/ui/toast';
import { ModelPicker } from '../common/ModelPicker';
import { useViewer } from '../common/viewer';
import { notConverted, skippedText, toCheck } from './skippedText';
import { startImport, type ImportTarget } from './startImport';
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
      /** A text of its own instead of the problem's (a lost answer, a busy server). */
      text?: string;
      title?: string;
      /** The result is not known: the server may have the import; this is the mode to repeat it with. */
      unknown?: { mode: ImportTarget['mode'] | undefined };
    };

export interface MoodleImportDialogProps {
  onClose: () => void;
  /** After a successful import: opens M2-10's editor with the new draft (or the target chapter, read again). */
  onOpenEditor: (chapterId: string) => void;
  /**
   * PV-12 (R93, CH-040): import into this existing chapter (from its editor) instead of a new one: no model to choose,
   * "Přidat na konec" or "Nahradit obsah" over the version the editor shows. `dirty`: the editor has unsaved changes.
   */
  target?: { chapterId: string; version: number; name: string; dirty: boolean };
  /**
   * PV-12 (DEVCR-PV-12 MINOR-1): the import was written into `target`, however the dialog ends – its summary closed
   * (X, Escape) or the import sent to the background and finished later. The editor reads the chapter again.
   * ("Zobrazit v editoru" is `onOpenEditor`.)
   */
  onImported?: (chapterId: string) => void;
}

/** Failures of a target import that are about the chapter, not the file (their own title, no Moodle guide). */
const CHAPTER_PROBLEMS = new Set([
  'VERSION_CONFLICT',
  'NOT_PERMITTED',
  'NOT_FOUND',
  'MODEL_NOT_PUBLISHED',
  'CONTENT_INVALID',
]);

/** How long a pointer is ignored after the start: it is the second click of a double click (#571). */
const DOUBLE_CLICK_MS = 500;

/** Share of the bar the upload takes; the operation's own percent fills the rest. */
const UPLOAD_SHARE = 30;

/**
 * Import of a Moodle book (#25, #115, board KDoplnky "Import z Moodle"): the main model first (D1, published models
 * only), then the ZIP; the upload with progress, the operation over SSE, then the summary with what was converted and
 * what was not, or "Tento soubor neumíme importovat" with the way to export a book from Moodle.
 */
export default function MoodleImportDialog({ onClose, onOpenEditor, onImported, target }: MoodleImportDialogProps) {
  const { t, i18n } = useTranslation('chapters');
  const me = useViewer().user?.id;
  const [model, setModel] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  const [operationStart, setOperationStart] = useState<Operation | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const createKey = useIdempotencyKey();
  const startedAtRef = useRef(0);
  const justStarted = () => performance.now() - startedAtRef.current < DOUBLE_CLICK_MS;
  // The key of an import that was sent whole and got no result: until the key changes, no later try can tell that
  // nothing was imported.
  const unsureKeyRef = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  // #403: the summary and the failure replace the progress and its focused button ("Pokračovat na pozadí", "Zrušit");
  // removing a focused element moves the focus to <body> (no blur in jsdom, nor per the HTML spec), so React Aria's
  // FocusScope has nothing to restore. The keyboard goes to the outcome instead, as on JoinByCode: it is read first and
  // its action is one Tab away. The outcome is a group named by its title (the summary: the dialog's new title; the
  // failure: its own) and described by its text, so the focus reads "Import dokončen s upozorněními" or "Tento soubor
  // neumíme importovat" and then what happened; its notices are not live regions too
  // (live="off": announced once, not by the region and again by the focus). Keyed on the phase kind: the chapter's
  // name arriving later does not move the focus again (a keyboard user may be on "Otevřít v editoru" by then).
  const outcomeRef = useRef<HTMLDivElement>(null);
  const outcomeTextId = `${useId()}-outcome`;
  // "Zkusit jiný soubor" goes with its phase too: the keyboard goes to the choice of the file, the button before the input.
  const againRef = useRef(false);
  useEffect(() => {
    if (phase.kind === 'done' || phase.kind === 'failed') outcomeRef.current?.focus();
    if (phase.kind === 'form' && againRef.current) {
      againRef.current = false;
      const input = bodyRef.current?.querySelector('input[type="file"]');
      (input?.previousElementSibling as HTMLElement | null | undefined)?.focus();
    }
  }, [phase.kind]);

  // #715: a running import is left only on purpose: a reload would cut its upload, and nothing would say it goes on.
  const navigate = useNavigate();
  const guard = useLeaveGuard(false, navigate, phase.kind === 'uploading' || phase.kind === 'processing');
  // The import may end under the question about leaving, whose closing does not reach the outcome: it takes the focus
  // then, after the closed dialog has given it back.
  const asking = guard.pending !== null;
  const askedRef = useRef(false);
  useEffect(() => {
    if (asking) askedRef.current = true;
    else if (askedRef.current) {
      askedRef.current = false;
      const frame = requestAnimationFrame(() => outcomeRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [asking]);

  const live = useOperation(operationStart, (finished) => {
    if (finished.state === 'succeeded' && finished.result && typeof finished.result === 'object') {
      const summary = finished.result as MoodleImportSummary;
      setPhase({ kind: 'done', summary, name: null });
      if (target) return; // the editor shows the chapter's name already
      getChapterSummary(summary.chapterId).then(
        (chapter) => setPhase({ kind: 'done', summary, name: chapter.name ?? null }),
        // eslint-disable-next-line mish/no-dropped-rejection -- only the name is missing: the import is already shown as done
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
    if (chosen.size === 0) {
      setFile(null);
      setFileError(t('import.file.empty'));
      return;
    }
    setFileError(null);
    setFile(chosen);
  };

  const start = (mode?: ImportTarget['mode']) => {
    if (!file || (target ? !mode : !model)) return;
    setFileError(null);
    const into =
      target && mode ? { chapterId: target.chapterId, version: target.version, mode } : { mainModelId: model!.id };
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase({ kind: 'uploading', percent: 0 });
    // #524: the same file, target and mode after a lost answer is the same import.
    const key = createKey.keyFor({ into, name: file.name, size: file.size, modified: file.lastModified });
    let sent = false;
    startImport({
      file,
      into,
      idempotencyKey: key,
      onProgress: (percent) => {
        sent ||= percent >= 100;
        setPhase({ kind: 'uploading', percent });
      },
      signal: controller.signal,
    }).then(
      (started) => {
        // Answered: whatever becomes of the operation, choosing the file again is a new import.
        createKey.done();
        setPhase({ kind: 'processing', operation: started });
        setOperationStart(started);
      },
      (error: unknown) => {
        createKey.failed(error);
        if (controller.signal.aborted) return;
        // A 4xx is a refusal; no response, 408, 5xx or a cut-off body say nothing about an import that was sent whole.
        const refused = isApiError(error) && error.status < 500 && error.status !== 408;
        if (!refused && sent) unsureKeyRef.current = key;
        // A changed target has its own advice, which holds whether or not an earlier try was what changed it.
        const unsure = unsureKeyRef.current === key && !(isApiError(error) && error.code === 'VERSION_CONFLICT');
        if (!unsure && isApiError(error) && error.status === 401) {
          // The session, not the file: the form as it was, and the same button works after signing in.
          setFileError(problemMessage(i18n, error));
          setPhase({ kind: 'form' });
        } else if (unsure) {
          setPhase({
            kind: 'failed',
            problem: { code: 'INTERNAL_ERROR' },
            title: t('import.failed.unknownTitle'),
            text: target ? t('import.target.unknown') : t('import.failed.unknown'),
            unknown: { mode },
          });
        } else if (isApiError(error) && error.status === 429) {
          // The gateway's upload limit (shared with model uploads): nothing was sent on, trying later is the fix.
          setPhase({
            kind: 'failed',
            problem: { code: 'RATE_LIMITED' },
            title: t('import.failed.busyTitle'),
            text: t('import.failed.busy'),
          });
        } else if (isApiError(error) && error.errors?.some((e) => e.code === 'UPLOAD_TOO_SLOW')) {
          // The server waits only so long for the whole file.
          setPhase({
            kind: 'failed',
            problem: { code: 'REQUEST_INVALID' },
            title: t('import.failed.slowTitle'),
            text: t('import.failed.slow'),
          });
        } else if (refused) {
          setPhase({ kind: 'failed', problem: error });
        } else {
          // The server starts nothing without the whole file: uploading again is the fix.
          setPhase({
            kind: 'failed',
            problem: { code: 'INTERNAL_ERROR' },
            title: t('import.failed.interruptedTitle'),
            text: t('import.failed.interrupted'),
          });
        }
      },
    );
  };

  const reset = () => {
    againRef.current = true;
    setFile(null);
    setOperationStart(null);
    setPhase({ kind: 'form' });
  };

  const close = () => {
    abortRef.current?.abort();
    if (phase.kind === 'done' && target) onImported?.(phase.summary.chapterId);
    // Only the live view stops; the server keeps converting, and the draft appears in the teacher's list (M2-11 UI).
    // Into a chapter: its editor still reloads when the import finishes (the follow outlives the dialog).
    if (phase.kind === 'processing' && target && onImported) {
      const chapterId = target.chapterId;
      followOperation(phase.operation.id, { onOperation: () => undefined }).then(
        (end) => {
          if (end.reason === 'finished' && end.operation.state === 'succeeded') onImported(chapterId);
        },
        (error: unknown) => console.warn('[chapters] import stream failed', phase.operation.id, (error as Error).name),
      );
    }
    if (phase.kind === 'processing')
      showToast({
        tone: 'info',
        title: t('import.background.title'),
        description: target ? t('import.target.backgroundText') : t('import.background.text'),
      });
    // The whole file is sent: the server may take the import on although the answer is no longer awaited.
    if (phase.kind === 'uploading' && phase.percent >= 100)
      showToast({
        tone: 'info',
        title: t('import.failed.unknownTitle'),
        description: target ? t('import.target.sentText') : t('import.background.sentText'),
      });
    onClose();
  };

  // The footer of a running import: the double click may land on the button that replaced the pressed one.
  const closeRunning = (event: { pointerType: string }) => {
    const pointer = event.pointerType !== 'keyboard' && event.pointerType !== 'virtual';
    if (pointer && justStarted()) return;
    close();
  };

  const busy = phase.kind === 'uploading' || phase.kind === 'processing';
  useEffect(() => {
    if (!busy) return;
    startedAtRef.current = performance.now();
    // Not left to the dialog, which puts it on X: a second Enter would cancel the import.
    bodyRef.current?.focus();
  }, [busy]);
  const title =
    phase.kind === 'done'
      ? notConverted(phase.summary.skipped).length + toCheck(phase.summary.skipped).length > 0
        ? t('import.done.titleWarnings')
        : t('import.done.title')
      : busy
        ? t('import.progress.title')
        : target
          ? t('import.target.title')
          : t('import.title');
  /**
   * #615, CH-041: main areas lost already refuse the import; the catalogue's "fix the highlighted places" has nothing to
   * highlight here, so each is named with what to do in the editor.
   */
  const lostAreas = (problem: Problem | { code: string }): string | null => {
    const errors = ('errors' in problem ? problem.errors : undefined) ?? [];
    const lost = errors.filter((e) => e.code === 'MAIN_AREA_MISSING');
    if (lost.length === 0) return null;
    const sentences = lost.map((e) => {
      const param = (key: string) => String(e.params?.[key] ?? '');
      return t('import.target.lostArea', {
        place: param('place'),
        title: param('title'),
        hasModel: param('modelName') ? 'yes' : 'no',
        model: param('modelName'),
      });
    });
    if (lost.length < errors.length) sentences.push(problemMessage(i18n, problem));
    return sentences.join(' ');
  };
  // #978: the file is fine to read, but none of its pages could be taken over: nothing was written anywhere.
  const nothing = phase.kind === 'failed' ? leftOutOfNothing(phase.problem) : null;
  const failedTitle = nothing
    ? t('import.nothing.title')
    : phase.kind === 'failed' && target && CHAPTER_PROBLEMS.has(phase.problem.code)
      ? t('import.target.failedTitle')
      : t('import.failed.title');

  return (
    <>
      <LeaveGuardDialog
        isOpen={guard.pending !== null}
        title={t('import.leave.title')}
        text={t('import.leave.text')}
        closeLabel={t('import.leave.close')}
        stayLabel={t('import.leave.stay')}
        leaveLabel={t('import.leave.leave')}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
      <Dialog
        isOpen
        onOpenChange={(open) => (open ? undefined : close())}
        // #571: what follows the form is shorter, so the second click of a double click hits the backdrop – also when
        // the import has already ended by then.
        shouldCloseOnInteractOutside={() => !busy && !justStarted()}
        title={title}
        closeLabel={t('import.close')}
        // #355: every phase's buttons have the phase's key, so each phase mounts its own. Without it React kept the first
        // button element and changed it in place (the form's quiet "Zrušit" became the summary's primary "Otevřít
        // v editoru"), and the Button's colour transition showed a quiet → primary blend with too little contrast.
        actions={() => {
          if (phase.kind === 'form' && target)
            return (
              <Fragment key="form">
                <Button variant="quiet" onPress={close}>
                  {t('import.cancel')}
                </Button>
                <Button variant="secondary" onPress={() => start('append')} isDisabled={!file}>
                  {t('import.target.append')}
                </Button>
                <Button onPress={() => start('replace')} isDisabled={!file}>
                  {t('import.target.replace')}
                </Button>
              </Fragment>
            );
          if (phase.kind === 'form')
            return (
              <Fragment key="form">
                <Button variant="quiet" onPress={close}>
                  {t('import.cancel')}
                </Button>
                <Button onPress={() => start()} isDisabled={!model || !file}>
                  {t('import.start')}
                </Button>
              </Fragment>
            );
          if (phase.kind === 'processing')
            return (
              <Button key="processing" variant="quiet" onPress={closeRunning}>
                {t('import.background.close')}
              </Button>
            );
          if (phase.kind === 'uploading')
            return (
              <Button key="uploading" variant="quiet" onPress={closeRunning}>
                {t('import.cancel')}
              </Button>
            );
          if (phase.kind === 'done')
            return (
              <Button key="done" onPress={() => onOpenEditor(phase.summary.chapterId)}>
                {target ? t('import.target.show') : t('import.done.openEditor')}
              </Button>
            );
          if (phase.kind === 'failed')
            return (
              <Fragment key="failed">
                <Button variant="quiet" onPress={close}>
                  {t('import.close')}
                </Button>
                <Button variant={phase.unknown ? 'secondary' : 'primary'} onPress={reset}>
                  {t('import.failed.again')}
                </Button>
                {phase.unknown && (
                  // The same file, target and mode: the server answers with the import it may already have (#524).
                  <Button onPress={() => start(phase.unknown?.mode)}>{t('import.failed.retry')}</Button>
                )}
              </Fragment>
            );
          return null;
        }}
      >
        {/* No aria-busy (#601): it would cover the live regions of the progress and may hold them back. */}
        <div
          ref={bodyRef}
          className={styles['body']}
          tabIndex={busy ? -1 : undefined}
          role={busy ? 'group' : undefined}
          aria-label={busy ? t('import.progress.label') : undefined}
        >
          {phase.kind === 'form' && target && (
            <>
              <p className={styles['text']}>{t('import.target.intro', { name: target.name })}</p>
              <p className={styles['hint']}>{t('import.target.modes')}</p>
              {target.dirty && (
                <Notification tone="warning" title={t('import.target.unsavedTitle')}>
                  <p className={styles['text']}>{t('import.target.unsaved')}</p>
                </Notification>
              )}
              <DropZone
                title={t('import.file.title')}
                description={t('import.file.description')}
                buttonLabel={t('import.file.button')}
                accept=".zip,application/zip"
                multiple={false}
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
          {phase.kind === 'form' && !target && (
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
              into={target !== undefined}
              fileName={file?.name ?? ''}
              percent={
                phase.kind === 'uploading'
                  ? Math.round((phase.percent * UPLOAD_SHARE) / 100)
                  : UPLOAD_SHARE + Math.round(((operation?.progress?.percent ?? 0) * (100 - UPLOAD_SHARE)) / 100)
              }
              step={phase.kind === 'uploading' ? 'UPLOAD' : (operation?.progress?.step ?? 'WAITING')}
            />
          )}
          {phase.kind === 'done' && (
            <div
              ref={outcomeRef}
              tabIndex={-1}
              role="group"
              aria-label={title}
              aria-describedby={outcomeTextId}
              className={styles['outcome']}
            >
              <div id={outcomeTextId} className={styles['body']}>
                <Summary summary={phase.summary} name={phase.name} />
              </div>
            </div>
          )}
          {phase.kind === 'failed' && (
            // Named by the failure's own title (not the dialog's): it is what a screen reader says first, also with
            // VoiceOver's hints (descriptions) off. Described by the rest of the notice, so the title is read once.
            <div
              ref={outcomeRef}
              tabIndex={-1}
              role="group"
              aria-label={phase.title ?? failedTitle}
              aria-describedby={outcomeTextId}
              className={styles['outcome']}
            >
              <Notification tone="danger" live="off" title={phase.title ?? failedTitle}>
                <div id={outcomeTextId}>
                  <p className={styles['text']}>
                    {nothing
                      ? nothing.length === 0
                        ? t('import.nothing.empty')
                        : target
                          ? t('import.nothing.target')
                          : t('import.nothing.new')
                      : target && phase.problem.code === 'VERSION_CONFLICT'
                        ? // Not the catalogue's "make your changes again": an earlier attempt may be what changed it.
                          t('import.target.conflict')
                        : (phase.text ?? lostAreas(phase.problem) ?? problemMessage(i18n, phase.problem))}
                  </p>
                  {nothing && nothing.length > 0 && <SkippedList items={nothing} />}
                  {phase.problem.code === 'ARCHIVE_REJECTED' && (
                    <p className={styles['text']}>{t('import.failed.guide')}</p>
                  )}
                </div>
              </Notification>
            </div>
          )}
        </div>
      </Dialog>
      <ModelPicker
        // An import into a new chapter: it starts as a draft.
        ownDraftsOf={me}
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

function ImportProgress({
  fileName,
  percent,
  step,
  into,
}: {
  fileName: string;
  percent: number;
  step: string;
  into: boolean;
}) {
  const { t } = useTranslation('chapters');
  const stepText = (() => {
    switch (step) {
      case 'UPLOAD':
        return t('import.progress.upload', { name: fileName });
      case 'VIRUS_SCAN':
        return t('import.progress.VIRUS_SCAN');
      case 'VIRUS_SCAN_DELAYED':
        return t('import.progress.VIRUS_SCAN_DELAYED');
      case 'ARCHIVE':
        return t('import.progress.ARCHIVE');
      case 'CHAPTER':
        return into ? t('import.target.progress') : t('import.progress.CHAPTER');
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

/**
 * The parts left out, when that left nothing to import (the operation's error then carries them, one per field error);
 * `null` for any other failure.
 */
function leftOutOfNothing(problem: Problem | { code: string }): MoodleImportSummarySkippedItem[] | null {
  const errors = ('errors' in problem ? problem.errors : undefined) ?? [];
  if (!errors.some((e) => e.code === 'CHAPTER_CONTENT_EMPTY')) return null;
  return notConverted(
    errors
      .filter((e) => e.code !== 'CHAPTER_CONTENT_EMPTY')
      .map(({ code, params }) => ({
        code,
        ...(typeof params?.['source'] === 'string' ? { source: params['source'] } : {}),
        ...(params ? { params } : {}),
      })),
  );
}

function SkippedList({ items }: { items: readonly MoodleImportSummarySkippedItem[] }) {
  const { t } = useTranslation('chapters');
  return (
    <ul className={styles['list']}>
      {keyed(items).map(({ key, item }) => {
        // The page's title from the book; its path in the archive only without one.
        const title = item.params?.['title'];
        const source = typeof title === 'string' && title ? title : item.source;
        return (
          <li key={key}>
            {source ? t('import.done.source', { text: skippedText(t, item), source }) : skippedText(t, item)}
          </li>
        );
      })}
    </ul>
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
  const check = toCheck(summary.skipped);
  const counts = { subchapters: summary.subchapters, images: summary.images ?? 0 };
  const into = summary.mode === 'replace' || summary.mode === 'append' ? summary.mode : null;
  return (
    <>
      {into ? (
        <p className={styles['text']}>
          {into === 'replace' ? t('import.target.done.replace', counts) : t('import.target.done.append', counts)}
        </p>
      ) : (
        <p className={styles['text']}>
          {t('import.done.created', counts)} <StatusBadge tone="neutral" label={t('import.done.draft')} />
        </p>
      )}
      {/* A line of its own: the name is read after the summary has the focus, or not at all (#601). */}
      {name && <p className={styles['text']}>{t('import.done.name', { name })}</p>}
      <Notification tone="success" title={t('import.done.converted')} live="off">
        <p className={styles['text']}>{t('import.done.convertedText')}</p>
      </Notification>
      {missing.length > 0 && (
        <Notification tone="warning" title={t('import.done.skipped', { count: missing.length })} live="off">
          <SkippedList items={missing} />
          {/* Only embedded content leaves a marked block in the text. */}
          {missing.some((item) => item.code === 'UNSUPPORTED_ELEMENT') && (
            <p className={styles['text']}>{t('import.done.skippedHint')}</p>
          )}
        </Notification>
      )}
      {check.length > 0 && (
        <Notification tone="warning" title={t('import.done.check', { count: check.length })} live="off">
          <SkippedList items={check} />
        </Notification>
      )}
      <p className={styles['hint']}>
        {into === 'replace' ? t('import.target.modelsHint') : t('import.done.modelsHint')}
      </p>
    </>
  );
}
